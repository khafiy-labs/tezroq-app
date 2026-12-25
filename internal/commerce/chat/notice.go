package chat

import (
	"context"
	"crypto/sha256"
	"errors"
	"log"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
)

// noticeKey starts the client_key of a message that the system wrote. A
// member cannot use such a key.
const noticeKey = "order-status:"

var errNoticeQueueFull = errors.New("buyer chat queue full")

// notices holds the only statuses that the buyer hears about. The other ones
// need no action of the buyer, so a message about them would be noise.
var notices = map[string][2]string{
	"confirmed": {"tasdiqlandi", "подтверждён"},
	"ready":     {"tayyor", "готов"},
	"cancelled": {"bekor qilindi", "отменён"},
}

// noticeText has both languages, because an order does not record the language
// of its buyer.
func noticeText(shop string, o orderFacts, status string) string {
	words, ok := notices[status]
	if !ok {
		return ""
	}
	return shop + "\nBuyurtma " + o.label + " " + words[0] + ".\nЗаказ " + o.label + " " + words[1] + "." + o.people
}

// orderFacts is what a notice says about an order.
type orderFacts struct {
	label string
	// people names the two persons when another person receives the order.
	people string
}

func loadFacts(ctx context.Context, tx pgx.Tx, org, shop, order string) (orderFacts, error) {
	o, err := dbsql.New(tx).GetOrderNotice(ctx, dbsql.GetOrderNoticeParams{OrganizationID: org, StoreID: shop, ID: order})
	if err != nil {
		return orderFacts{}, err
	}
	return orderFacts{orders.Label(o.Number), peopleText(customer.PeopleOf(o.Contact, o.RecipientName, o.RecipientPhone))}, nil
}

// maxName keeps a notice short. The checkout accepts a much longer name.
const maxName = 100

func peopleText(p customer.People) string {
	name := func(text string) string {
		short := []rune(strings.Join(strings.Fields(text), " "))
		return string(short[:min(len(short), maxName)])
	}
	recipient := name(p.Recipient.Name)
	if !p.Other || recipient == "" {
		return ""
	}
	out := "\nQabul qiluvchi / Получатель: " + recipient
	if orderer := name(p.Orderer.Name); orderer != "" {
		out = "\nBuyurtmachi / Заказчик: " + orderer + out
	}
	return out
}

// OrderStatus queues a notice for the buyer in the transaction that changed
// the order. Each status of an order makes at most one notice. A buyer whom no
// bot can reach gets nothing, and the order still changes. The caller has set
// the tenant context.
func (s *Service) OrderStatus(ctx context.Context, tx pgx.Tx, org, shop, user, order, status string) error {
	if _, ok := notices[status]; !ok || !s.Enabled() {
		return nil
	}
	// A chat database issue must not roll back the seller's business change.
	// Isolate the optional side effect in a savepoint, not another network call.
	save, err := tx.Begin(ctx)
	if err != nil {
		return err
	}
	if err = s.orderStatus(ctx, save, org, shop, user, order, status); err != nil {
		_ = save.Rollback(ctx)
		log.Print("buyer notice queue unavailable")
		return nil
	}
	return save.Commit(ctx)
}

func (s *Service) orderStatus(ctx context.Context, tx pgx.Tx, org, shop, user, order, status string) error {
	var telegram, name string
	err := tx.QueryRow(ctx, `SELECT b.telegram_id,s.name FROM tezroq.orders o
 JOIN tezroq.buyers b ON (b.organization_id,b.store_id,b.user_id)=(o.organization_id,o.store_id,o.actor_id)
 JOIN tezroq.stores s ON (s.organization_id,s.id)=(o.organization_id,o.store_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id::text=$3 AND o.status=$4`, org, shop, order, status).Scan(&telegram, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // Not an order of the Mini App.
	}
	if err != nil {
		return err
	}
	facts, err := loadFacts(ctx, tx, org, shop, order)
	if err != nil {
		return err
	}
	_, err = s.queueNotice(ctx, tx, org, shop, user, telegram, order, noticeKey+order+":"+status, noticeText(name, facts, status))
	return err
}

// queueNotice writes a single private system message with the existing
// delivery queue's immutable bot/recipient and idempotency key. No API call.
func (s *Service) queueNotice(ctx context.Context, tx pgx.Tx, org, shop, user, telegram, order, key, text string) (bool, error) {
	_, state, err := s.reach(ctx, tx, org, shop, telegram, 0, 0)
	if err != nil || state != stateLinked {
		return false, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO tezroq.chat_conversations(organization_id,store_id,telegram_id) VALUES($1,$2,$3)
 ON CONFLICT (organization_id,store_id,telegram_id) DO NOTHING`, org, shop, telegram); err != nil {
		return false, err
	}
	var id string
	var last, first int64
	if err = tx.QueryRow(ctx, `SELECT id::text,last_seq,coalesce(bot_id,0) FROM tezroq.chat_conversations
 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 FOR UPDATE`, org, shop, telegram).Scan(&id, &last, &first); err != nil {
		return false, err
	}
	bot, state, err := s.reach(ctx, tx, org, shop, telegram, 0, first)
	if err != nil || state != stateLinked {
		return false, err
	}
	var known bool
	var waiting int
	if err = tx.QueryRow(ctx, `SELECT coalesce(bool_or(client_key=$4),false),count(*) FILTER (WHERE status IN ('pending','retry','sending'))
 FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3`, org, shop, id, key).Scan(&known, &waiting); err != nil {
		return false, err
	}
	if known {
		return true, nil
	}
	if waiting >= maxQueue {
		return false, errNoticeQueueFull
	}
	hash := sha256.Sum256([]byte(text))
	if _, err = tx.Exec(ctx, `INSERT INTO tezroq.chat_messages(organization_id,store_id,conversation_id,seq,direction,bot_id,telegram_id,order_id,body,actor_id,client_key,request_hash,status,next_attempt_at)
 VALUES($1,$2,$3,$4,'out',$5,$6,nullif($7,'')::uuid,$8,$9,$10,$11,'pending',now())`, org, shop, id, last+1, bot, telegram, order, text, user, key, hash[:]); err != nil {
		return false, err
	}
	// last_message_at stays, so a notice does not move the chat in the inbox.
	if _, err = tx.Exec(ctx, "UPDATE tezroq.chat_conversations SET last_seq=$4,updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND id=$3", org, shop, id, last+1); err != nil {
		return false, err
	}
	return true, outbox.Publish(ctx, tx, org, shop, eventMessage, "")
}
