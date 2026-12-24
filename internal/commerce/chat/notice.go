package chat

import (
	"context"
	"crypto/sha256"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
)

// noticeKey starts the client_key of a message that the system wrote. A
// member cannot use such a key.
const noticeKey = "order-status:"

// notices holds the only statuses that the buyer hears about. The other ones
// need no action of the buyer, so a message about them would be noise.
var notices = map[string][2]string{
	"confirmed": {"tasdiqlandi", "подтверждён"},
	"ready":     {"tayyor", "готов"},
	"cancelled": {"bekor qilindi", "отменён"},
}

// noticeText has both languages, because an order does not record the language
// of its buyer.
func noticeText(shop, order, status string) string {
	words, ok := notices[status]
	if !ok {
		return ""
	}
	number := "#" + order[max(0, len(order)-8):]
	return shop + "\nBuyurtma " + number + " " + words[0] + ".\nЗаказ " + number + " " + words[1] + "."
}

// OrderStatus queues a notice for the buyer in the transaction that changed
// the order. Each status of an order makes at most one notice. A buyer whom no
// bot can reach gets nothing, and the order still changes. The caller has set
// the tenant context.
func (s *Service) OrderStatus(ctx context.Context, tx pgx.Tx, org, shop, user, order, status string) error {
	if _, ok := notices[status]; !ok || !s.Enabled() {
		return nil
	}
	var telegram, name string
	err := tx.QueryRow(ctx, `SELECT b.telegram_id,s.name FROM tezroq.orders o
 JOIN tezroq.buyers b ON (b.organization_id,b.store_id,b.user_id)=(o.organization_id,o.store_id,o.actor_id)
 JOIN tezroq.stores s ON (s.organization_id,s.id)=(o.organization_id,o.store_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id::text=$3`, org, shop, order).Scan(&telegram, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // Not an order of the Mini App.
	}
	if err != nil {
		return err
	}
	if _, state, err := s.reach(ctx, tx, org, shop, telegram, 0, 0); err != nil || state != stateLinked {
		return err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO tezroq.chat_conversations(organization_id,store_id,telegram_id) VALUES($1,$2,$3)
 ON CONFLICT (organization_id,store_id,telegram_id) DO NOTHING`, org, shop, telegram); err != nil {
		return err
	}
	var id string
	var last, first int64
	if err = tx.QueryRow(ctx, `SELECT id::text,last_seq,coalesce(bot_id,0) FROM tezroq.chat_conversations
 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 FOR UPDATE`, org, shop, telegram).Scan(&id, &last, &first); err != nil {
		return err
	}
	bot, state, err := s.reach(ctx, tx, org, shop, telegram, 0, first)
	if err != nil || state != stateLinked {
		return err
	}
	key := noticeKey + order + ":" + status
	var known bool
	var waiting int
	if err = tx.QueryRow(ctx, `SELECT coalesce(bool_or(client_key=$4),false),count(*) FILTER (WHERE status IN ('pending','retry','sending'))
 FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3`, org, shop, id, key).Scan(&known, &waiting); err != nil {
		return err
	}
	if known || waiting >= maxQueue {
		return nil
	}
	text := noticeText(name, order, status)
	hash := sha256.Sum256([]byte(text))
	if _, err = tx.Exec(ctx, `INSERT INTO tezroq.chat_messages(organization_id,store_id,conversation_id,seq,direction,bot_id,telegram_id,order_id,body,actor_id,client_key,request_hash,status,next_attempt_at)
 VALUES($1,$2,$3,$4,'out',$5,$6,$7,$8,$9,$10,$11,'pending',now())`, org, shop, id, last+1, bot, telegram, order, text, user, key, hash[:]); err != nil {
		return err
	}
	// last_message_at stays, so a notice does not move the chat in the inbox.
	if _, err = tx.Exec(ctx, "UPDATE tezroq.chat_conversations SET last_seq=$4,updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND id=$3", org, shop, id, last+1); err != nil {
		return err
	}
	return outbox.Publish(ctx, tx, org, shop, eventMessage, "")
}
