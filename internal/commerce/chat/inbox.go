package chat

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf16"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Events of the dashboard stream. They only tell the client to read again.
const (
	eventMessage = "chat.message.v1"
	eventStatus  = "chat.status.v1"
	eventUpdated = "chat.updated.v1"
)

// Limits of Telegram in UTF-16 units.
const (
	maxText    = 4096
	maxCaption = 1024
)

// Incoming is a message that Telegram sent in a verified webhook.
type Incoming struct {
	Update, ID int64
	// Reply is the message that the buyer answered, or zero.
	Reply int64
	Text  string
	// File is the Telegram file of a photo, or empty.
	File string
	// Name is what the buyer calls himself in Telegram.
	Name string
}

// clean removes the characters that PostgreSQL refuses or that nobody can
// see. The text stays plain: every client must escape it as text.
func clean(text string) string {
	text = strings.ReplaceAll(strings.ToValidUTF8(text, "\uFFFD"), "\r\n", "\n")
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, text))
}

func cut(text string, limit int) string {
	if r := []rune(text); len(r) > limit {
		return string(r[:limit])
	}
	return text
}

func units(text string) int { return len(utf16.Encode([]rune(text))) }

// Photos reports whether the chat can store a photo.
func (s *Service) Photos() bool { return s.Files != nil }

// Answered returns the place of the message that the sender answered, or nil.
// The answered message is more certain than any selection.
func Answered(ctx context.Context, tx pgx.Tx, c Sender, reply int64) (*Place, error) {
	if reply == 0 {
		return nil, nil
	}
	if err := c.enter(ctx, tx); err != nil {
		return nil, err
	}
	var p Place
	err := tx.QueryRow(ctx, `SELECT m.organization_id::text,m.store_id::text,coalesce(m.order_id::text,'') FROM tezroq.chat_messages m
 JOIN tezroq.buyer_chats b ON (b.organization_id,b.store_id,b.bot_id,b.telegram_id)=(m.organization_id,m.store_id,m.bot_id,m.telegram_id)
 WHERE m.bot_id=$1 AND m.telegram_id=$2 AND m.telegram_message_id=$3 AND ($4='' OR m.store_id::text=$4)
 ORDER BY m.created_at DESC LIMIT 1`, c.Bot, c.account(), reply, c.Shop).Scan(&p.org, &p.Shop, &p.Order)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &p, name(ctx, tx, &p)
}

// admits reports whether the store takes this message. An order and an open
// conversation continue in each state. Only a new question needs a store that
// takes them, or a tester of its bot.
func admits(ctx context.Context, tx pgx.Tx, c Sender, p Place) (bool, error) {
	if p.Order != "" {
		return true, nil
	}
	sales, err := store.HoldSales(ctx, tx, p.org, p.Shop)
	if err != nil {
		return false, err
	}
	return asks(ctx, tx, c, p, sales)
}

// asks reports whether the sender can write to the store without an order. The
// message came through a bot, so the chats are on, and the shared bot works
// when it has no store of its own.
func asks(ctx context.Context, tx pgx.Tx, c Sender, p Place, sales store.Sales) (bool, error) {
	questions, err := policy.LoadQuestions(ctx, tx, p.org, p.Shop, sales, true, c.Shop == "")
	if err != nil || questions.Open() {
		return err == nil, err
	}
	ok, err := dbsql.New(tx).HasOpenConversation(ctx, dbsql.HasOpenConversationParams{OrganizationID: p.org, StoreID: p.Shop, TelegramID: c.account()})
	if err != nil || ok || c.Shop == "" {
		return ok, err
	}
	return bot.IsTester(ctx, tx, p.org, p.Shop, c.account())
}

// Receive stores the message in the conversation of the place. It returns
// store.ErrClosed and stores nothing when the store takes no new questions. It
// returns true when the buyer should learn where the messages now go. The
// caller has recorded the update in the same transaction.
func Receive(ctx context.Context, tx pgx.Tx, c Sender, p Place, m Incoming) (announce bool, err error) {
	if err := tenant.Scope(ctx, tx, p.org, p.Shop); err != nil {
		return false, err
	}
	if ok, err := admits(ctx, tx, c, p); err != nil {
		return false, err
	} else if !ok {
		return false, store.ErrClosed
	}
	var id string
	var seq int64
	var reopened bool
	// The insert waits for a parallel message, so the select below sees it.
	if _, err = tx.Exec(ctx, `INSERT INTO tezroq.chat_conversations(organization_id,store_id,telegram_id) VALUES($1,$2,$3)
 ON CONFLICT (organization_id,store_id,telegram_id) DO NOTHING`, p.org, p.Shop, c.account()); err != nil {
		return false, err
	}
	if err = tx.QueryRow(ctx, `SELECT id::text,last_seq+1,status='resolved' FROM tezroq.chat_conversations
 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 FOR UPDATE`, p.org, p.Shop, c.account()).Scan(&id, &seq, &reopened); err != nil {
		return false, err
	}
	var same bool
	err = tx.QueryRow(ctx, `SELECT bot_id=$4 AND coalesce(order_id::text,'')=$5 AND created_at>now()-$6::int*interval '1 hour' FROM tezroq.chat_messages
 WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3 AND direction='in' ORDER BY seq DESC LIMIT 1`,
		p.org, p.Shop, id, c.Bot, p.Order, selectionHours).Scan(&same)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return false, err
	}
	var message string
	if err = tx.QueryRow(ctx, `INSERT INTO tezroq.chat_messages(organization_id,store_id,conversation_id,seq,direction,bot_id,telegram_id,order_id,body,update_id,telegram_message_id,status,reply_to_id)
 VALUES($1,$2,$3,$4,'in',$5,$6,nullif($7,'')::uuid,$8,$9,nullif($10::bigint,0),'received',
 (SELECT id FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3 AND bot_id=$5 AND telegram_message_id=$11 ORDER BY seq DESC LIMIT 1))
 RETURNING id::text`, p.org, p.Shop, id, seq, c.Bot, c.account(), p.Order, cut(clean(m.Text), maxText), m.Update, m.ID, m.Reply).Scan(&message); err != nil {
		return false, err
	}
	if m.File != "" {
		if _, err = tx.Exec(ctx, `INSERT INTO tezroq.chat_photos(organization_id,store_id,conversation_id,message_id,file_id) VALUES($1,$2,$3,$4,$5)`,
			p.org, p.Shop, id, message, m.File); err != nil {
			return false, err
		}
	}
	if _, err = tx.Exec(ctx, `UPDATE tezroq.chat_conversations SET status='open',bot_id=$4,telegram_name=$5,last_seq=$6,unread=unread+1,
 last_message_at=clock_timestamp(),updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND id=$3`,
		p.org, p.Shop, id, c.Bot, cut(strings.Join(strings.Fields(clean(m.Name)), " "), 130), seq); err != nil {
		return false, err
	}
	return !same || reopened, outbox.Publish(ctx, tx, p.org, p.Shop, eventMessage, "")
}
