package chat

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const (
	// maxQueue limits the unsent messages of one conversation.
	maxQueue = 50
	// maxLoose limits the photos of one member that no message uses yet.
	maxLoose = 20
	pageSize = 25
	maxPage  = 100
	// maxSearch limits the text of a search.
	maxSearch = 100
)

var (
	errChat     = &api.Error{Status: 404, Code: "CHAT_NOT_FOUND"}
	errMessage  = &api.Error{Status: 404, Code: "MESSAGE_NOT_FOUND"}
	errPhoto    = &api.Error{Status: 404, Code: "PHOTO_NOT_FOUND"}
	errFiles    = &api.Error{Status: 503, Code: codeStorage}
	errJSON     = &api.Error{Status: 400, Code: "INVALID_JSON"}
	errBlocked  = &api.Error{Status: 409, Code: "CHAT_BLOCKED"}
	errPhotoBad = &api.Error{Status: 422, Code: codeImage, Field: "image"}
)

func invalid(field string) error {
	return &api.Error{Status: 422, Code: "INVALID_MESSAGE", Field: field}
}

func (h handler) registerMessages(r chi.Router) {
	const root = "/api/v1/stores/{store_id}/chats"
	slots := api.NewLimiter(64)
	// A photo stays in memory while it is checked.
	uploads := api.NewLimiter(8)
	limited := func(next http.HandlerFunc) http.HandlerFunc {
		return slots.Wrap("chat", "RATE_LIMITED", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "private, no-store")
			next(w, r)
		})
	}
	r.Get(root, limited(h.inbox))
	r.Get(root+"/{id}", limited(h.conversation))
	r.Patch(root+"/{id}", limited(h.setStatus))
	r.Delete(root+"/{id}", limited(h.erase))
	r.Post(root+"/{id}/read", limited(h.read))
	r.Get(root+"/{id}/messages", limited(h.history))
	r.Post(root+"/{id}/messages", limited(h.compose))
	r.Post(root+"/{id}/messages/{message_id}/retry", limited(h.retry))
	r.Post(root+"/{id}/photos", uploads.Wrap("chat", "RATE_LIMITED", h.upload))
	r.Get(root+"/{id}/photos/{photo_id}", limited(h.photo))
}

// scope is an authorized member in the store of the path.
type scope struct{ org, shop, user string }

func (h handler) member(r *http.Request, write bool, action access.Action, fn func(context.Context, pgx.Tx, scope) (any, error)) (any, error) {
	ctx := r.Context()
	return h.stores.SellerTx(r, write, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, &api.Error{Status: 404, Code: "STORE_NOT_FOUND"}
		}
		if err := store.Active(ctx, tx, user, s, action); err != nil {
			return nil, err
		}
		return fn(ctx, tx, scope{s.OrganizationID, s.StoreID, user})
	})
}

func reply(w http.ResponseWriter, status int, out any, err error) {
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, status, out)
}

func decode(w http.ResponseWriter, r *http.Request, into any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	d.DisallowUnknownFields()
	return d.Decode(into) == nil && d.Decode(new(any)) == io.EOF
}

type customerView struct {
	ID   *string `json:"id"`
	Name string  `json:"name"`
}

type lastView struct {
	Text      string `json:"text"`
	Direction string `json:"direction"`
	Status    string `json:"status"`
	Photo     bool   `json:"photo"`
}

type conversationView struct {
	ID       string       `json:"id"`
	Customer customerView `json:"customer"`
	// Order is the newest order that a message names.
	Order       *string `json:"order_id"`
	OrderNumber *int64  `json:"order_number"`
	Status      string  `json:"status"`
	Unread      int     `json:"unread"`
	LastSeq     int64   `json:"last_seq,string"`
	// Last is nil while the conversation has no message.
	Last    *lastView  `json:"last_message"`
	At      *time.Time `json:"last_message_at"`
	Updated time.Time  `json:"updated_at"`
	// State is set only for one conversation.
	State string `json:"state,omitempty"`
}

// The profile name of the store has priority over the name in Telegram. The
// last message skips the notices about an order, because they need no answer.
const conversationQuery = `SELECT c.id::text,cu.id::text,coalesce(cu.display_name,c.telegram_name),c.status,c.unread,c.last_seq,c.last_message_at,c.updated_at,
 left(m.body,160),m.direction,m.status,p.id IS NOT NULL,c.telegram_id,coalesce(c.bot_id,0),
 (SELECT x.order_id::text FROM tezroq.chat_messages x WHERE (x.organization_id,x.store_id,x.conversation_id)=(c.organization_id,c.store_id,c.id)
  AND x.order_id IS NOT NULL ORDER BY x.seq DESC LIMIT 1) FROM tezroq.chat_conversations c
 LEFT JOIN tezroq.buyers b ON (b.organization_id,b.store_id,b.telegram_id)=(c.organization_id,c.store_id,c.telegram_id)
 LEFT JOIN tezroq.customers cu ON (cu.organization_id,cu.id)=(b.organization_id,b.customer_id)
 LEFT JOIN LATERAL (SELECT * FROM tezroq.chat_messages x WHERE (x.organization_id,x.store_id,x.conversation_id)=(c.organization_id,c.store_id,c.id)
  AND NOT starts_with(coalesce(x.client_key,''),'` + noticeKey + `') ORDER BY x.seq DESC LIMIT 1) m ON true
 LEFT JOIN tezroq.chat_photos p ON (p.organization_id,p.store_id,p.message_id)=(m.organization_id,m.store_id,m.id)
 WHERE c.organization_id=$1 AND c.store_id=$2 `

func scanConversation(row pgx.Row) (v conversationView, telegram string, bot int64, err error) {
	var text, direction, status *string
	var photo bool
	err = row.Scan(&v.ID, &v.Customer.ID, &v.Customer.Name, &v.Status, &v.Unread, &v.LastSeq, &v.At, &v.Updated, &text, &direction, &status, &photo, &telegram, &bot, &v.Order)
	if err == nil && text != nil {
		v.Last = &lastView{*text, *direction, public(*status), photo}
	}
	return
}

// public hides that a process holds the message now.
func public(status string) string {
	if status == statusSending {
		return statusPending
	}
	return status
}

func pageLimit(raw string) (int, error) {
	if raw == "" {
		return pageSize, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > maxPage {
		return 0, invalid("limit")
	}
	return n, nil
}

func (h handler) inbox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, err := pageLimit(q.Get("limit"))
	status, unread, search := q.Get("status"), q.Get("unread"), clean(q.Get("q"))
	if err == nil && units(search) > maxSearch {
		err = invalid("q")
	}
	if err == nil && status != "" && status != "open" && status != "resolved" {
		err = invalid("status")
	}
	if err == nil && unread != "" && unread != "true" {
		err = invalid("unread")
	}
	var at *time.Time
	var id *string
	if raw := q.Get("cursor"); raw != "" && err == nil {
		if at, id = openCursor(raw); at == nil {
			err = invalid("cursor")
		}
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	out, err := h.member(r, false, access.ChatRead, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		search, err := searchOrder(ctx, tx, s, search)
		if err != nil {
			return nil, err
		}
		rows, err := tx.Query(ctx, conversationQuery+`AND c.last_message_at IS NOT NULL AND ($3='' OR c.status=$3) AND (NOT $4 OR c.unread>0)
 AND ($5::timestamptz IS NULL OR (c.last_message_at,c.id)<($5,$6::uuid))
 AND ($8='' OR strpos(lower(coalesce(cu.display_name,'')),lower($8))>0 OR strpos(lower(c.telegram_name),lower($8))>0
  OR ($8 LIKE '#_%' OR length($8)>=6) AND EXISTS (SELECT FROM tezroq.chat_messages x
   WHERE (x.organization_id,x.store_id,x.conversation_id)=(c.organization_id,c.store_id,c.id) AND strpos(x.order_id::text,lower(ltrim($8,'#')))>0))
 ORDER BY c.last_message_at DESC,c.id DESC LIMIT $7`,
			s.org, s.shop, status, unread != "", at, id, limit+1, search)
		if err != nil {
			return nil, err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (conversationView, error) {
			v, _, _, err := scanConversation(row)
			return v, err
		})
		if err != nil {
			return nil, err
		}
		if err = numberOrders(ctx, tx, s, items, func(v *conversationView) (*string, **int64) { return v.Order, &v.OrderNumber }); err != nil {
			return nil, err
		}
		var next *string
		if len(items) > limit {
			items = items[:limit]
			last := items[limit-1]
			next = new(base64.RawURLEncoding.EncodeToString([]byte(last.At.UTC().Format(time.RFC3339Nano) + " " + last.ID)))
		}
		var waiting int
		err = tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.chat_conversations WHERE organization_id=$1 AND store_id=$2 AND unread>0", s.org, s.shop).Scan(&waiting)
		return map[string]any{"items": items, "next_cursor": next, "unread_chats": waiting}, err
	})
	reply(w, 200, out, err)
}

// searchOrder replaces an order number with the ID that the messages have.
func searchOrder(ctx context.Context, tx pgx.Tx, s scope, search string) (string, error) {
	text, number := orders.Search(search)
	if number == nil {
		return search, nil
	}
	id, err := dbsql.New(tx).FindOrderByNumber(ctx, dbsql.FindOrderByNumberParams{OrganizationID: s.org, StoreID: s.shop, Number: *number})
	if errors.Is(err, pgx.ErrNoRows) {
		return text, nil
	}
	return "#" + id, err
}

func openCursor(raw string) (*time.Time, *string) {
	text, err := base64.RawURLEncoding.DecodeString(raw)
	when, id, _ := strings.Cut(string(text), " ")
	at, e := time.Parse(time.RFC3339Nano, when)
	var u pgtype.UUID
	if err != nil || e != nil || u.Scan(id) != nil {
		return nil, nil
	}
	return &at, &id
}

func (h handler) conversation(w http.ResponseWriter, r *http.Request) {
	out, err := h.member(r, false, access.ChatRead, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		v, telegram, last, err := scanConversation(tx.QueryRow(ctx, conversationQuery+"AND c.id::text=$3", s.org, s.shop, chi.URLParam(r, "id")))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errChat
		}
		if err == nil {
			_, v.State, err = h.reach(ctx, tx, s.org, s.shop, telegram, 0, last)
		}
		if err != nil {
			return v, err
		}
		one := []conversationView{v}
		err = numberOrders(ctx, tx, s, one, func(v *conversationView) (*string, **int64) { return v.Order, &v.OrderNumber })
		return one[0], err
	})
	reply(w, 200, out, err)
}

// held is a conversation whose row this transaction locks.
type held struct {
	id, telegram, status string
	bot, last            int64
}

func hold(ctx context.Context, tx pgx.Tx, s scope, id string) (c held, err error) {
	err = tx.QueryRow(ctx, `SELECT id::text,telegram_id,status,coalesce(bot_id,0),last_seq FROM tezroq.chat_conversations
 WHERE organization_id=$1 AND store_id=$2 AND id::text=$3 FOR UPDATE`, s.org, s.shop, id).Scan(&c.id, &c.telegram, &c.status, &c.bot, &c.last)
	if errors.Is(err, pgx.ErrNoRows) {
		err = errChat
	}
	return c, err
}

func (h handler) setStatus(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Status string `json:"status"`
	}
	if !decode(w, r, &input) {
		store.Fail(w, errJSON)
		return
	}
	if input.Status != "open" && input.Status != "resolved" {
		store.Fail(w, invalid("status"))
		return
	}
	out, err := h.member(r, true, access.ChatWrite, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		c, err := hold(ctx, tx, s, chi.URLParam(r, "id"))
		if err != nil || c.status == input.Status {
			return input, err
		}
		if _, err = tx.Exec(ctx, "UPDATE tezroq.chat_conversations SET status=$4,updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND id=$3", s.org, s.shop, c.id, input.Status); err != nil {
			return nil, err
		}
		return input, outbox.Publish(ctx, tx, s.org, s.shop, eventUpdated, "")
	})
	reply(w, 200, out, err)
}

// read marks the messages up to a sequence that the member saw. A later
// message stays unread.
func (h handler) read(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Seq int64 `json:"seq,string"`
	}
	if !decode(w, r, &input) {
		store.Fail(w, errJSON)
		return
	}
	out, err := h.member(r, true, access.ChatRead, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		c, err := hold(ctx, tx, s, chi.URLParam(r, "id"))
		if err != nil {
			return nil, err
		}
		if input.Seq < 0 || input.Seq > c.last {
			return nil, invalid("seq")
		}
		var before, unread int
		err = tx.QueryRow(ctx, `WITH old AS (SELECT unread FROM tezroq.chat_conversations WHERE organization_id=$1 AND store_id=$2 AND id=$3)
 UPDATE tezroq.chat_conversations c SET read_seq=greatest(c.read_seq,$4),updated_at=clock_timestamp(),
 unread=(SELECT count(*) FROM tezroq.chat_messages m WHERE m.organization_id=$1 AND m.store_id=$2 AND m.conversation_id=$3 AND m.direction='in' AND m.seq>greatest(c.read_seq,$4))
 FROM old WHERE c.organization_id=$1 AND c.store_id=$2 AND c.id=$3 RETURNING old.unread,c.unread`, s.org, s.shop, c.id, input.Seq).Scan(&before, &unread)
		if err == nil && before != unread {
			err = outbox.Publish(ctx, tx, s.org, s.shop, eventUpdated, "")
		}
		return map[string]int{"unread": unread}, err
	})
	reply(w, 200, out, err)
}

// erase deletes the stored conversation. Telegram keeps its own copy, and the
// audit log keeps who deleted it. The cleanup then deletes the photos.
func (h handler) erase(w http.ResponseWriter, r *http.Request) {
	_, err := h.member(r, true, access.ChatDelete, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		c, err := hold(ctx, tx, s, chi.URLParam(r, "id"))
		if err != nil {
			return nil, err
		}
		if _, err = tx.Exec(ctx, `UPDATE tezroq.chat_photos SET message_id=NULL,conversation_id=NULL,expires_at=now()
 WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3`, s.org, s.shop, c.id); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM tezroq.chat_conversations WHERE organization_id=$1 AND store_id=$2 AND id=$3", s.org, s.shop, c.id); err != nil {
			return nil, err
		}
		return nil, outbox.Publish(ctx, tx, s.org, s.shop, eventUpdated, "")
	})
	reply(w, http.StatusNoContent, nil, err)
}

type photoView struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Error  string `json:"error"`
	Width  *int   `json:"width"`
	Height *int   `json:"height"`
}

type messageView struct {
	ID        string `json:"id"`
	Seq       int64  `json:"seq,string"`
	Direction string `json:"direction"`
	// Text is plain. A client must show it as text, never as HTML.
	Text        string     `json:"text"`
	Photo       *photoView `json:"photo"`
	Order       *string    `json:"order_id"`
	OrderNumber *int64     `json:"order_number"`
	ReplyTo     *string    `json:"reply_to"`
	Actor       *string    `json:"actor_id"`
	Status      string     `json:"status"`
	Error       string     `json:"error"`
	Retry       *time.Time `json:"next_attempt_at"`
	Sent        *time.Time `json:"sent_at"`
	Created     time.Time  `json:"created_at"`
	// Automatic is true for a notice about an order that no person wrote.
	Automatic     bool            `json:"automatic"`
	InquiryCart   json.RawMessage `json:"inquiry_cart,omitempty"`
	RequestedDate *string         `json:"requested_date,omitempty"`
}

const messageQuery = `SELECT m.id::text,m.seq,m.direction,m.body,m.order_id::text,m.reply_to_id::text,m.actor_id::text,m.status,m.error_code,
 CASE WHEN m.status='retry' THEN m.next_attempt_at END,m.sent_at,m.created_at,p.id::text,p.status,p.error_code,p.width,p.height,starts_with(coalesce(m.client_key,''),'` + noticeKey + `'),m.inquiry_cart,m.inquiry_requested_date::text
 FROM tezroq.chat_messages m LEFT JOIN tezroq.chat_photos p ON (p.organization_id,p.store_id,p.message_id)=(m.organization_id,m.store_id,m.id)
 WHERE m.organization_id=$1 AND m.store_id=$2 `

func scanMessage(row pgx.Row) (m messageView, err error) {
	var id, status, code *string
	var p photoView
	err = row.Scan(&m.ID, &m.Seq, &m.Direction, &m.Text, &m.Order, &m.ReplyTo, &m.Actor, &m.Status, &m.Error, &m.Retry, &m.Sent, &m.Created, &id, &status, &code, &p.Width, &p.Height, &m.Automatic, &m.InquiryCart, &m.RequestedDate)
	if err == nil && id != nil {
		p.ID, p.Status, p.Error = *id, *status, *code
		m.Photo = &p
	}
	m.Status = public(m.Status)
	return m, err
}

func readMessage(ctx context.Context, tx pgx.Tx, s scope, id string) (messageView, error) {
	m, err := scanMessage(tx.QueryRow(ctx, messageQuery+"AND m.id=$3", s.org, s.shop, id))
	if err != nil {
		return m, err
	}
	one := []messageView{m}
	err = numberMessages(ctx, tx, s, one)
	return one[0], err
}

func numberMessages(ctx context.Context, tx pgx.Tx, s scope, items []messageView) error {
	return numberOrders(ctx, tx, s, items, func(m *messageView) (*string, **int64) { return m.Order, &m.OrderNumber })
}

// numberOrders adds the order number to each row that names an order.
func numberOrders[T any](ctx context.Context, tx pgx.Tx, s scope, items []T, fields func(*T) (*string, **int64)) error {
	ids := []string{}
	for i := range items {
		if order, _ := fields(&items[i]); order != nil {
			ids = append(ids, *order)
		}
	}
	numbers, err := orders.Numbers(ctx, tx, s.org, s.shop, ids)
	if err != nil {
		return err
	}
	for i := range items {
		if order, number := fields(&items[i]); order != nil {
			if n, ok := numbers[*order]; ok {
				*number = &n
			}
		}
	}
	return nil
}

// history returns messages in ascending order. Without a parameter it returns
// the newest page, cursor goes to older pages, and after returns what a client
// missed while it was offline.
func (h handler) history(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, err := pageLimit(q.Get("limit"))
	var marks [2]*int64
	for i, field := range []string{"cursor", "after"} {
		if raw := q.Get(field); raw != "" && err == nil {
			n, e := strconv.ParseInt(raw, 10, 64)
			if e != nil || n < 0 || marks[0] != nil {
				err = invalid(field)
			}
			marks[i] = &n
		}
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	cursor, after := marks[0], marks[1]
	out, err := h.member(r, false, access.ChatRead, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		id := chi.URLParam(r, "id")
		var last int64
		err := tx.QueryRow(ctx, "SELECT last_seq FROM tezroq.chat_conversations WHERE organization_id=$1 AND store_id=$2 AND id::text=$3", s.org, s.shop, id).Scan(&last)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errChat
		}
		if err != nil {
			return nil, err
		}
		order := "DESC"
		if after != nil {
			order = "ASC"
		}
		rows, err := tx.Query(ctx, messageQuery+`AND m.conversation_id=$3::uuid AND ($4::bigint IS NULL OR m.seq<$4) AND ($5::bigint IS NULL OR m.seq>$5)
 ORDER BY m.seq `+order+" LIMIT $6", s.org, s.shop, id, cursor, after, limit+1)
		if err != nil {
			return nil, err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (messageView, error) { return scanMessage(row) })
		if err != nil {
			return nil, err
		}
		if err = numberMessages(ctx, tx, s, items); err != nil {
			return nil, err
		}
		more := len(items) > limit
		if more {
			items = items[:limit]
		}
		out := map[string]any{"last_seq": strconv.FormatInt(last, 10), "next_cursor": nil, "more_after": after != nil && more}
		if after == nil {
			if more {
				out["next_cursor"] = strconv.FormatInt(items[limit-1].Seq, 10)
			}
			for i, j := 0, len(items)-1; i < j; i, j = i+1, j-1 {
				items[i], items[j] = items[j], items[i]
			}
		}
		out["items"] = items
		return out, nil
	})
	reply(w, 200, out, err)
}

type draft struct {
	Text  string `json:"text"`
	Order string `json:"order_id"`
	Reply string `json:"reply_to"`
	Photo string `json:"photo_id"`
}

func (d *draft) check() error {
	d.Text = clean(d.Text)
	switch {
	case d.Text == "" && d.Photo == "":
		return invalid("text")
	case d.Photo != "" && units(d.Text) > maxCaption, units(d.Text) > maxText:
		return invalid("text")
	}
	return nil
}

// compose queues a message. The loop of the API sends it, so a repeated or
// parallel request with one key never sends it twice.
func (h handler) compose(w http.ResponseWriter, r *http.Request) {
	var d draft
	if !decode(w, r, &d) {
		store.Fail(w, errJSON)
		return
	}
	idempotency := r.Header.Get("Idempotency-Key")
	err := d.check()
	if err == nil && (idempotency == "" || len(idempotency) > 128 || clean(idempotency) != idempotency || strings.HasPrefix(idempotency, noticeKey)) {
		err = invalid("Idempotency-Key")
	}
	if err == nil && !h.Enabled() {
		err = errDisabled
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	raw, _ := json.Marshal(d)
	hash := sha256.Sum256(raw)
	out, err := h.member(r, true, access.ChatWrite, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		return h.queue(ctx, tx, s, chi.URLParam(r, "id"), d, idempotency, hash[:])
	})
	reply(w, http.StatusCreated, out, err)
}

func (h handler) queue(ctx context.Context, tx pgx.Tx, s scope, id string, d draft, idempotency string, hash []byte) (any, error) {
	c, err := hold(ctx, tx, s, id)
	if err != nil {
		return nil, err
	}
	var message string
	var saved []byte
	err = tx.QueryRow(ctx, `SELECT id::text,request_hash FROM tezroq.chat_messages
 WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3 AND actor_id=$4 AND client_key=$5`, s.org, s.shop, c.id, s.user, idempotency).Scan(&message, &saved)
	if err == nil {
		if !bytes.Equal(saved, hash) {
			return nil, &api.Error{Status: 409, Code: "IDEMPOTENCY_KEY_REUSED"}
		}
		return readMessage(ctx, tx, s, message)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if d.Order != "" {
		if err := h.checkOrder(ctx, tx, s, c.telegram, d.Order); err != nil {
			return nil, err
		}
	}
	// A quote exists only in the chat of its own bot.
	var only int64
	if d.Reply != "" {
		err := tx.QueryRow(ctx, `SELECT bot_id FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3 AND id::text=$4 AND telegram_message_id IS NOT NULL`,
			s.org, s.shop, c.id, d.Reply).Scan(&only)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, invalid("reply_to")
		}
		if err != nil {
			return nil, err
		}
	}
	number, state, err := h.reach(ctx, tx, s.org, s.shop, c.telegram, only, c.bot)
	switch {
	case err != nil:
		return nil, err
	case state == stateNotStarted:
		return nil, errNotStarted
	case state == stateBlocked:
		return nil, errBlocked
	}
	var waiting int
	if err = tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.chat_messages WHERE conversation_id=$1 AND status IN ('pending','retry','sending')", c.id).Scan(&waiting); err != nil {
		return nil, err
	}
	if waiting >= maxQueue {
		return nil, &api.Error{Status: 429, Code: "CHAT_QUEUE_FULL"}
	}
	if err = tx.QueryRow(ctx, `INSERT INTO tezroq.chat_messages(organization_id,store_id,conversation_id,seq,direction,bot_id,telegram_id,order_id,body,reply_to_id,actor_id,client_key,request_hash,status,next_attempt_at)
 VALUES($1,$2,$3,$4,'out',$5,$6,nullif($7,'')::uuid,$8,nullif($9,'')::uuid,$10,$11,$12,'pending',now()) RETURNING id::text`,
		s.org, s.shop, c.id, c.last+1, number, c.telegram, d.Order, d.Text, d.Reply, s.user, idempotency, hash).Scan(&message); err != nil {
		return nil, err
	}
	if d.Photo != "" {
		tag, err := tx.Exec(ctx, `UPDATE tezroq.chat_photos SET message_id=$5,expires_at=NULL WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3 AND id::text=$4
 AND owner_id=$6 AND status='ready' AND message_id IS NULL AND expires_at>now()`, s.org, s.shop, c.id, d.Photo, message, s.user)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() != 1 {
			return nil, invalid("photo_id")
		}
	}
	if _, err = tx.Exec(ctx, `UPDATE tezroq.chat_conversations SET last_seq=$4,last_message_at=clock_timestamp(),updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND id=$3`,
		s.org, s.shop, c.id, c.last+1); err != nil {
		return nil, err
	}
	if err = outbox.Publish(ctx, tx, s.org, s.shop, eventMessage, ""); err != nil {
		return nil, err
	}
	return readMessage(ctx, tx, s, message)
}

// checkOrder accepts only an order of this buyer that the member may see.
func (h handler) checkOrder(ctx context.Context, tx pgx.Tx, s scope, telegram, order string) error {
	ok, err := owns(ctx, tx, s.org, s.shop, telegram, order)
	if err != nil {
		return err
	}
	if ok {
		m, err := access.Load(ctx, tx, s.org, s.shop, s.user)
		if err != nil {
			return err
		}
		var branch, assignee string
		if err = tx.QueryRow(ctx, orderTarget, s.org, s.shop, order).Scan(&branch, &assignee); err != nil {
			return err
		}
		ok = branch != "" && m.Can(access.OrderRead, access.Target{BranchID: branch, AssigneeID: assignee})
	}
	if !ok {
		return invalid("order_id")
	}
	return nil
}

const orderTarget = `SELECT coalesce(o.branch_id::text,''),
 coalesce((SELECT assignee::text FROM tezroq.order_history h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY version DESC LIMIT 1),'')
 FROM tezroq.orders o WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id::text=$3`

// retry queues a failed message again. An uncertain message may already be in
// the chat, so a person must accept a possible duplicate.
func (h handler) retry(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Confirm bool `json:"confirm_duplicate"`
	}
	if !decode(w, r, &input) {
		store.Fail(w, errJSON)
		return
	}
	if !h.Enabled() {
		store.Fail(w, errDisabled)
		return
	}
	out, err := h.member(r, true, access.ChatWrite, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		c, err := hold(ctx, tx, s, chi.URLParam(r, "id"))
		if err != nil {
			return nil, err
		}
		var id, status string
		var number int64
		err = tx.QueryRow(ctx, `SELECT id::text,status,bot_id FROM tezroq.chat_messages
 WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3 AND id::text=$4 AND direction='out' FOR UPDATE`, s.org, s.shop, c.id, chi.URLParam(r, "message_id")).Scan(&id, &status, &number)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errMessage
		}
		if err != nil {
			return nil, err
		}
		switch status {
		case statusSent:
			return nil, &api.Error{Status: 409, Code: "ALREADY_SENT"}
		case statusUncertain:
			if !input.Confirm {
				return nil, &api.Error{Status: 409, Code: codeUncertain}
			}
		}
		if status == statusFailed || status == statusUncertain {
			_, state, err := h.reach(ctx, tx, s.org, s.shop, c.telegram, number, 0)
			switch {
			case err != nil:
				return nil, err
			case state == stateNotStarted:
				return nil, errNotStarted
			case state == stateBlocked:
				return nil, errBlocked
			}
			if _, err = tx.Exec(ctx, `UPDATE tezroq.chat_messages SET status='pending',error_code='',attempts=0,next_attempt_at=now()
 WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.org, s.shop, id); err != nil {
				return nil, err
			}
			if _, err = tx.Exec(ctx, "UPDATE tezroq.chat_conversations SET updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND id=$3", s.org, s.shop, c.id); err != nil {
				return nil, err
			}
			if err = outbox.Publish(ctx, tx, s.org, s.shop, eventStatus, ""); err != nil {
				return nil, err
			}
		}
		return readMessage(ctx, tx, s, id)
	})
	reply(w, 200, out, err)
}

// fits applies the limits of sendPhoto. Telegram takes JPEG and PNG as photos.
func fits(i store.Image) bool {
	long, short := max(i.Width, i.Height), min(i.Width, i.Height)
	return (i.Mime == "image/jpeg" || i.Mime == "image/png") && len(i.Data) <= integrations.MaxFile && i.Width+i.Height <= 10000 && long <= 20*short
}

// upload stores a photo for a later message. Without one, the cleanup deletes
// it after an hour.
func (h handler) upload(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if !h.Photos() {
		store.Fail(w, errFiles)
		return
	}
	var s scope
	var id string
	_, err := h.member(r, true, access.ChatWrite, func(ctx context.Context, tx pgx.Tx, member scope) (any, error) {
		s = member
		c, err := hold(ctx, tx, s, chi.URLParam(r, "id"))
		if err != nil {
			return nil, err
		}
		// Parallel uploads to several conversations would each see free places.
		if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", strings.Join([]string{s.shop, "chat-photos", s.user}, "/")); err != nil {
			return nil, err
		}
		var loose int
		if err = tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.chat_photos WHERE organization_id=$1 AND store_id=$2 AND owner_id=$3 AND message_id IS NULL AND expires_at>now()", s.org, s.shop, s.user).Scan(&loose); err != nil {
			return nil, err
		}
		if loose >= maxLoose {
			return nil, &api.Error{Status: 429, Code: "UPLOAD_LIMIT"}
		}
		return nil, tx.QueryRow(ctx, `INSERT INTO tezroq.chat_photos(organization_id,store_id,conversation_id,owner_id,expires_at,lease_until)
 VALUES($1,$2,$3,$4,now()+interval '1 hour',now()+interval '2 minutes') RETURNING id::text`, s.org, s.shop, c.id, s.user).Scan(&id)
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	image, err := h.receive(r, key(s.org, s.shop, id))
	if err != nil {
		h.discard(r.Context(), s, id)
		store.Fail(w, err)
		return
	}
	out, err := h.member(r, true, access.ChatWrite, func(ctx context.Context, tx pgx.Tx, member scope) (any, error) {
		if member != s {
			return nil, errChat
		}
		tag, err := tx.Exec(ctx, `UPDATE tezroq.chat_photos SET status='ready',mime=$4,width=$5,height=$6,lease_until=NULL
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND lease_until>now() AND conversation_id IS NOT NULL`, s.org, s.shop, id, image.Mime, image.Width, image.Height)
		if err == nil && tag.RowsAffected() != 1 {
			err = errChat
		}
		return photoView{ID: id, Status: "ready", Width: &image.Width, Height: &image.Height}, err
	})
	if err != nil {
		h.discard(r.Context(), s, id)
	}
	reply(w, http.StatusCreated, out, err)
}

func (h handler) receive(r *http.Request, name string) (store.Image, error) {
	data, err := io.ReadAll(io.LimitReader(r.Body, integrations.MaxFile+1))
	if err != nil {
		return store.Image{}, errPhotoBad
	}
	image, err := store.ParseImage(data, r.Header.Get("Content-Type"))
	if err != nil || !fits(image) {
		return store.Image{}, errPhotoBad
	}
	// Shorter than the lease of the row.
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if h.put(ctx, name, image) != nil {
		return store.Image{}, errFiles
	}
	return image, nil
}

// discard lets the cleanup take the photo now. Without it, the photo expires
// after an hour.
func (h handler) discard(ctx context.Context, s scope, id string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	_ = h.scoped(ctx, s.org, s.shop, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "UPDATE tezroq.chat_photos SET expires_at=now(),lease_until=NULL WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND message_id IS NULL", s.org, s.shop, id)
		return err
	})
}

// photo signs short addresses. Every request checks the member again.
func (h handler) photo(w http.ResponseWriter, r *http.Request) {
	var name string
	_, err := h.member(r, false, access.ChatRead, func(ctx context.Context, tx pgx.Tx, s scope) (any, error) {
		var id, status string
		err := tx.QueryRow(ctx, `SELECT id::text,status FROM tezroq.chat_photos WHERE organization_id=$1 AND store_id=$2 AND conversation_id::text=$3 AND id::text=$4
 AND (message_id IS NOT NULL OR owner_id=$5 AND expires_at>now())`, s.org, s.shop, chi.URLParam(r, "id"), chi.URLParam(r, "photo_id"), s.user).Scan(&id, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errPhoto
		}
		if err == nil && status != "ready" {
			return nil, &api.Error{Status: 409, Code: "PHOTO_NOT_READY"}
		}
		name = key(s.org, s.shop, id)
		return nil, err
	})
	if err == nil && !h.Photos() {
		err = errFiles
	}
	var links store.Links
	if err == nil {
		var e1, e2 error
		links.URL, e1 = h.Files.SensitiveURL(r.Context(), name)
		links.Preview, e2 = h.Files.SensitiveURL(r.Context(), name+".png")
		if e1 != nil || e2 != nil {
			err = errFiles
		}
	}
	reply(w, 200, links, err)
}
