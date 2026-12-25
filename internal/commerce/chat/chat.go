// Package chat links a Telegram account to a store through a bot and decides
// which store and order a message of the buyer belongs to.
package chat

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"maps"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

const (
	linkTime = 10 * time.Minute
	maxLinks = 10
	// selectionHours limits how long a selected store takes the messages. An
	// older selection could send a message to a store that the buyer forgot.
	selectionHours = 12
	// Telegram shows at most 100 buttons in one message.
	maxStores = 15
	maxOrders = 5
)

// Service is off until On is set. The bots then behave as before.
type Service struct {
	On   bool
	Bots *bot.Service
	// Token belongs to the shared bot. Empty when the shared bot has no webhook.
	Token string
	// Files stores the photos. Nil turns the photos off.
	Files Files
	// Keep is the explicit retention in days. Zero disables history expiry.
	Keep int

	mu       sync.Mutex
	username string
}

func (s *Service) Enabled() bool { return s != nil && s.On }

func (s *Service) shared() int64 {
	if s.Token == "" {
		return 0
	}
	return s.Bots.Shared
}

func (s *Service) client(token string) integrations.Bot {
	return integrations.Bot{Token: token, Transport: s.Bots.Transport}
}

// sharedName asks Telegram once for the username of the shared bot.
func (s *Service) sharedName(ctx context.Context) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.username == "" {
		info, err := s.client(s.Token).Me(ctx)
		if err != nil || info.Username == "" {
			return "", &api.Error{Status: 503, Code: "BOT_UNAVAILABLE"}
		}
		s.username = info.Username
	}
	return s.username, nil
}

// Sender is a private chat that Telegram named in a verified webhook. The
// caller has set app.telegram_bot for the bot.
type Sender struct {
	Bot, ID int64
	// Org and Shop are set for the bot of one store and empty for the shared bot.
	Org, Shop string
}

func (c Sender) account() string { return strconv.FormatInt(c.ID, 10) }

func (c Sender) enter(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, "SELECT set_config('app.telegram_sender',$1,true)", c.account())
	return err
}

// Place is the destination of a message. An empty order is a general question.
type Place struct {
	org, Shop, Name, Order string
	// Number is the order number that people see.
	Number int64
}

// Route is a certain Place, a choice for the buyer, or nothing when the
// buyer has not opened a store from this bot.
type Route struct {
	Place   *Place
	Choices []Place
}

func (r Route) number(numbers map[string]int64) Route {
	if r.Place != nil {
		r.Place.Number = numbers[r.Place.Order]
	}
	for i := range r.Choices {
		r.Choices[i].Number = numbers[r.Choices[i].Order]
	}
	return r
}

// link is the start parameter of a bot link: rand.Text uses only these characters.
var link = regexp.MustCompile(`^[A-Z2-7]{26}$`)

// IsLink reports whether a start parameter looks like a link of this package.
func IsLink(text string) bool { return link.MatchString(text) }

func digest(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

// issue creates a one-time link. The account and the bot must come from an
// active Mini App session, and tx must have the tenant context of the store.
func issue(ctx context.Context, tx pgx.Tx, org, shop, telegram string, bot int64, order string) (string, time.Time, error) {
	var until time.Time
	if order != "" {
		ok, err := owns(ctx, tx, org, shop, telegram, order)
		if err != nil {
			return "", until, err
		}
		if !ok {
			return "", until, &api.Error{Status: 404, Code: "ORDER_NOT_FOUND"}
		}
	}
	// Parallel requests of one account would each see free places.
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", strings.Join([]string{shop, "chat", telegram}, "/")); err != nil {
		return "", until, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM tezroq.chat_links WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 AND expires_at<=now()", org, shop, telegram); err != nil {
		return "", until, err
	}
	var live int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.chat_links WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3", org, shop, telegram).Scan(&live); err != nil {
		return "", until, err
	}
	if live >= maxLinks {
		return "", until, &api.Error{Status: 429, Code: "TOO_MANY_LINKS"}
	}
	token := rand.Text()
	err := tx.QueryRow(ctx, `INSERT INTO tezroq.chat_links(digest,organization_id,store_id,bot_id,telegram_id,order_id,expires_at)
 VALUES($1,$2,$3,$4,$5,nullif($6,'')::uuid,now()+$7::int*interval '1 second') RETURNING expires_at`,
		digest(token), org, shop, bot, telegram, order, int(linkTime/time.Second)).Scan(&until)
	return token, until, err
}

// owns reports whether the account placed this order in the store.
func owns(ctx context.Context, tx pgx.Tx, org, shop, telegram, order string) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM tezroq.orders o JOIN tezroq.buyers b ON (b.organization_id,b.store_id,b.user_id)=(o.organization_id,o.store_id,o.actor_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND b.telegram_id=$3 AND o.id::text=$4)`, org, shop, telegram, order).Scan(&ok)
	return ok, err
}

// Link uses a one-time link and selects its store and order. It returns nil
// for a link that is old, used, or made for another account or bot.
func Link(ctx context.Context, tx pgx.Tx, c Sender, token string) (*Place, error) {
	if err := c.enter(ctx, tx); err != nil {
		return nil, err
	}
	var p Place
	err := tx.QueryRow(ctx, `UPDATE tezroq.chat_links SET used_at=now()
 WHERE digest=$1 AND bot_id=$2 AND telegram_id=$3 AND used_at IS NULL AND expires_at>now() AND ($4='' OR store_id::text=$4)
 RETURNING organization_id::text,store_id::text,coalesce(order_id::text,'')`, digest(token), c.Bot, c.account(), c.Shop).Scan(&p.org, &p.Shop, &p.Order)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := join(ctx, tx, c, p.org, p.Shop); err != nil {
		return nil, err
	}
	return &p, choose(ctx, tx, c, &p)
}

// Open links the sender to the store of a store bot. The bot itself names the store.
func Open(ctx context.Context, tx pgx.Tx, c Sender) error {
	if err := c.enter(ctx, tx); err != nil {
		return err
	}
	return join(ctx, tx, c, c.Org, c.Shop)
}

func join(ctx context.Context, tx pgx.Tx, c Sender, org, shop string) error {
	if err := tenant.Scope(ctx, tx, org, shop); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO tezroq.buyer_chats(organization_id,store_id,bot_id,telegram_id) VALUES($1,$2,$3,$4)
 ON CONFLICT (bot_id,telegram_id,organization_id,store_id) DO UPDATE SET linked_at=now()`, org, shop, c.Bot, c.account())
	if err != nil {
		return err
	}
	return seen(ctx, tx, c, false)
}

// choose makes p the only selected place of the sender and loads its name.
func choose(ctx context.Context, tx pgx.Tx, c Sender, p *Place) error {
	if _, err := tx.Exec(ctx, `UPDATE tezroq.buyer_chats SET selected_at=CASE WHEN store_id=$3 THEN now() END,
 order_id=CASE WHEN store_id=$3 THEN nullif($4,'')::uuid END WHERE bot_id=$1 AND telegram_id=$2`, c.Bot, c.account(), p.Shop, p.Order); err != nil {
		return err
	}
	if err := name(ctx, tx, p); err != nil || p.Order == "" {
		return err
	}
	numbers, err := orders.Numbers(ctx, tx, p.org, p.Shop, []string{p.Order})
	p.Number = numbers[p.Order]
	return err
}

// name also sets the tenant context of the place.
func name(ctx context.Context, tx pgx.Tx, p *Place) error {
	if err := tenant.Scope(ctx, tx, p.org, p.Shop); err != nil {
		return err
	}
	return tx.QueryRow(ctx, "SELECT name FROM tezroq.stores WHERE organization_id=$1 AND id=$2", p.org, p.Shop).Scan(&p.Name)
}

// seen records in every store of the bot whether the sender blocked it.
func seen(ctx context.Context, tx pgx.Tx, c Sender, blocked bool) error {
	_, err := tx.Exec(ctx, `UPDATE tezroq.buyer_chats SET blocked_at=CASE WHEN $3 THEN now() END
 WHERE bot_id=$1 AND telegram_id=$2 AND (blocked_at IS NOT NULL)<>$3`, c.Bot, c.account(), blocked)
	return err
}

// Seen records that the sender blocked or unblocked the bot.
func Seen(ctx context.Context, tx pgx.Tx, c Sender, blocked bool) error {
	if err := c.enter(ctx, tx); err != nil {
		return err
	}
	return seen(ctx, tx, c, blocked)
}

type linked struct {
	Place
	fresh bool
	// orders are the open orders of the buyer, newest first.
	orders []string
	// asks is whether the store takes a message without an order.
	asks bool
}

// decide never guesses. Only a recent selection of the buyer, or the only
// possible destination, is certain.
func decide(list []linked) Route {
	for _, l := range list {
		if l.fresh {
			p := l.Place
			return Route{Place: &p}
		}
	}
	if len(list) == 0 {
		return Route{}
	}
	if len(list) == 1 && len(list[0].orders) <= 1 {
		p := list[0].Place
		p.Order = strings.Join(list[0].orders, "")
		return Route{Place: &p}
	}
	if out := choices(list); len(out) > 0 {
		return Route{Choices: out}
	}
	// No store takes a message, and Receive says so.
	p := list[0].Place
	p.Order = ""
	return Route{Place: &p}
}

func choices(list []linked) (out []Place) {
	for _, l := range list {
		p := l.Place
		for _, p.Order = range l.orders {
			out = append(out, p)
		}
		if l.asks {
			p.Order = ""
			out = append(out, p)
		}
	}
	return out
}

// Find returns the destination of a message from the sender.
func Find(ctx context.Context, tx pgx.Tx, c Sender) (Route, error) {
	list, numbers, err := places(ctx, tx, c, false)
	return decide(list).number(numbers), err
}

// Choices returns every place that takes a message of the sender now, also when
// one is already selected.
func Choices(ctx context.Context, tx pgx.Tx, c Sender) ([]Place, error) {
	list, numbers, err := places(ctx, tx, c, true)
	return Route{Choices: choices(list)}.number(numbers).Choices, err
}

// places lists the stores of the sender with their open orders. Without all
// it stops at a store that the sender selected recently.
// The map holds the numbers of the orders in the list.
func places(ctx context.Context, tx pgx.Tx, c Sender, all bool) ([]linked, map[string]int64, error) {
	// A message proves that the sender did not block the bot.
	if err := Seen(ctx, tx, c, false); err != nil {
		return nil, nil, err
	}
	// A bot can move to another store, so the old rows of a store bot do not count.
	rows, err := tx.Query(ctx, `SELECT organization_id::text,store_id::text,coalesce(order_id::text,''),
 coalesce(selected_at>now()-$4::int*interval '1 hour',false)
 FROM tezroq.buyer_chats WHERE bot_id=$1 AND telegram_id=$2 AND ($3='' OR store_id::text=$3)
 ORDER BY selected_at DESC NULLS LAST,linked_at DESC LIMIT $5`, c.Bot, c.account(), c.Shop, selectionHours, maxStores)
	if err != nil {
		return nil, nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (l linked, err error) {
		return l, row.Scan(&l.org, &l.Shop, &l.Order, &l.fresh)
	})
	if err != nil {
		return nil, nil, err
	}
	numbers := map[string]int64{}
	for i := range list {
		l := &list[i]
		if err := name(ctx, tx, &l.Place); err != nil {
			return nil, nil, err
		}
		only := l.fresh && !all
		if !only {
			if l.orders, err = open(ctx, tx, l.org, l.Shop, c.account()); err != nil {
				return nil, nil, err
			}
		}
		ids := l.orders
		if l.Order != "" {
			ids = append([]string{l.Order}, ids...)
		}
		found, err := orders.Numbers(ctx, tx, l.org, l.Shop, ids)
		if err != nil {
			return nil, nil, err
		}
		maps.Copy(numbers, found)
		if only {
			break
		}
		sales, err := store.LoadSales(ctx, tx, l.org, l.Shop)
		if err != nil {
			return nil, nil, err
		}
		if l.asks, err = asks(ctx, tx, c, l.Place, sales); err != nil {
			return nil, nil, err
		}
	}
	return list, numbers, nil
}

func open(ctx context.Context, tx pgx.Tx, org, shop, telegram string) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT o.id::text FROM tezroq.orders o JOIN tezroq.buyers b ON (b.organization_id,b.store_id,b.user_id)=(o.organization_id,o.store_id,o.actor_id)
 JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.version=1
 WHERE o.organization_id=$1 AND o.store_id=$2 AND b.telegram_id=$3 AND o.status NOT IN ('completed','cancelled')
 ORDER BY h.created_at DESC,o.id DESC LIMIT $4`, org, shop, telegram, maxOrders)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

const buttonPrefix = "chat:"

// IsButton reports whether the data of a button came from Button.
func IsButton(data string) bool { return strings.HasPrefix(data, buttonPrefix) }

// Button packs the place into the 64 bytes that Telegram allows.
func (p Place) Button() string {
	return buttonPrefix + pack(p.Shop) + ":" + pack(p.Order)
}

func pack(id string) string {
	var u pgtype.UUID
	if u.Scan(id) != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(u.Bytes[:])
}

func unpack(text string) string {
	raw, err := base64.RawURLEncoding.DecodeString(text)
	if err != nil || len(raw) != 16 {
		return ""
	}
	return pgtype.UUID{Bytes: [16]byte(raw), Valid: true}.String()
}

// Press selects the place of a button. Anyone can send any data, so it checks
// the store and the order against the sender. It returns nil for a refusal.
func Press(ctx context.Context, tx pgx.Tx, c Sender, data string) (*Place, error) {
	shop, order, _ := strings.Cut(strings.TrimPrefix(data, buttonPrefix), ":")
	p := Place{Shop: unpack(shop), Order: unpack(order)}
	if p.Shop == "" || order != "" && p.Order == "" || c.Shop != "" && c.Shop != p.Shop {
		return nil, nil
	}
	if err := Seen(ctx, tx, c, false); err != nil {
		return nil, err
	}
	err := tx.QueryRow(ctx, "SELECT organization_id::text FROM tezroq.buyer_chats WHERE bot_id=$1 AND telegram_id=$2 AND store_id=$3", c.Bot, c.account(), p.Shop).Scan(&p.org)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if p.Order != "" {
		if err := tenant.Scope(ctx, tx, p.org, p.Shop); err != nil {
			return nil, err
		}
		if ok, err := owns(ctx, tx, p.org, p.Shop, c.account(), p.Order); !ok || err != nil {
			return nil, err
		}
	}
	return &p, choose(ctx, tx, c, &p)
}
