package chat

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// QueueNextNotice turns a committed sale fact into a normal private message.
// The lock and handled marker commit with the message, so process crashes and
// multiple API replicas cannot enqueue it twice. Transport remains separate.
func (s *Service) QueueNextNotice(ctx context.Context) (bool, error) {
	if !s.Enabled() {
		return false, nil
	}
	worked := false
	err := transaction.WithinRetryableTx(ctx, s.Bots.DB, func(tx pgx.Tx) error {
		worked = false
		var org, shop, id string
		// The SECURITY DEFINER selects and locks only identifiers; read and
		// write content with the exact tenant scope in this same transaction.
		err := tx.QueryRow(ctx, "SELECT org::text,shop::text,event_id::text FROM tezroq.next_buyer_notice()").Scan(&org, &shop, &id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := tenant.Scope(ctx, tx, org, shop); err != nil {
			return err
		}
		var kind, key, order, quote, telegram, actor, title string
		var version int
		var fresh bool
		err = tx.QueryRow(ctx, `SELECT e.kind,e.event_key,coalesce(e.order_id::text,''),coalesce(e.quote_id::text,''),coalesce(e.quote_version,0),
 e.telegram_id,e.actor_id::text,s.name,e.created_at>clock_timestamp()-interval '24 hours'
 FROM tezroq.buyer_notice_events e JOIN tezroq.stores s ON (s.organization_id,s.id)=(e.organization_id,e.store_id)
 WHERE e.organization_id=$1 AND e.store_id=$2 AND e.id=$3 AND e.handled_at IS NULL AND e.next_attempt_at<=clock_timestamp() FOR UPDATE OF e SKIP LOCKED`, org, shop, id).Scan(&kind, &key, &order, &quote, &version, &telegram, &actor, &title, &fresh)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		worked = true
		valid := fresh
		if valid && quote != "" {
			// Never tell the buyer to act on a superseded/expired offer.
			err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.quotes q JOIN tezroq.chat_messages i ON (i.organization_id,i.store_id,i.id,i.telegram_id)=(q.organization_id,q.store_id,q.inquiry_id,q.buyer_telegram) AND i.inquiry_key IS NOT NULL JOIN tezroq.quote_versions v ON (v.organization_id,v.store_id,v.quote_id,v.version)=(q.organization_id,q.store_id,q.id,q.version)
 WHERE (q.organization_id,q.store_id,q.id) = ($1,$2,$3) AND q.status='quoted' AND q.version=$4 AND q.buyer_telegram=$5 AND v.valid_until>now())`, org, shop, quote, version, telegram).Scan(&valid)
		} else if valid {
			err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.orders o JOIN tezroq.buyers b ON (b.organization_id,b.store_id,b.user_id)=(o.organization_id,o.store_id,o.actor_id)
 WHERE (o.organization_id,o.store_id,o.id)=($1,$2,$3) AND b.telegram_id=$4 AND ($5::text<>'created' OR o.status NOT IN ('cancelled','completed')))`, org, shop, order, telegram, kind).Scan(&valid)
		}
		if err != nil {
			return err
		}
		outcome := "skipped"
		if valid {
			if kind == "handover" {
				paid, err := payment.OrderSummary(ctx, tx, org, shop, order)
				if err != nil {
					return err
				}
				if paid.Remaining > 0 {
					kind = "handover_unpaid"
				}
			}
			var facts orderFacts
			if quote == "" {
				if facts, err = loadFacts(ctx, tx, org, shop, order); err != nil {
					return err
				}
			}
			text := eventNoticeText(title, facts, quote, version, kind)
			queued, err := s.queueNotice(ctx, tx, org, shop, actor, telegram, order, noticeKey+key, text)
			if errors.Is(err, errNoticeQueueFull) {
				_, err = tx.Exec(ctx, `UPDATE tezroq.buyer_notice_events SET next_attempt_at=clock_timestamp()+interval '30 seconds' WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND handled_at IS NULL`, org, shop, id)
				return err
			}
			if err != nil {
				return err
			}
			if queued {
				outcome = "queued"
			}
		}
		_, err = tx.Exec(ctx, `UPDATE tezroq.buyer_notice_events SET handled_at=clock_timestamp(),outcome=$4 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND handled_at IS NULL`, org, shop, id, outcome)
		return err
	})
	return worked, err
}

func eventNoticeText(shop string, o orderFacts, quote string, version int, kind string) string {
	if kind == "offer" {
		uz, ru := "Do‘kon sizga narx taklifi yubordi.", "Магазин отправил вам предложение цены."
		if version > 1 {
			uz, ru = "Do‘kon narx taklifini yangiladi.", "Магазин обновил предложение цены."
		}
		return shop + "\n#" + quote[max(0, len(quote)-8):] + " · " + uz + " Narx va shartlarni ko‘rish uchun do‘konni oching.\n" + ru + " Откройте магазин, чтобы увидеть цену и условия."
	}
	words := map[string][2]string{
		"created":          {"Buyurtmangiz yaratildi. Keyingi qadamni ko‘rish uchun do‘konni oching.", "Ваш заказ создан. Откройте магазин, чтобы увидеть следующий шаг."},
		"payment":          {"Do‘kon to‘lovingizni qabul qildi. Buyurtma holatini ko‘rish uchun do‘konni oching.", "Магазин принял вашу оплату. Откройте магазин, чтобы увидеть статус заказа."},
		"receipt_rejected": {"Chek qabul qilinmadi. Nima qilish kerakligini ko‘rish uchun do‘konni oching.", "Чек не принят. Откройте магазин, чтобы увидеть, что делать дальше."},
		"handover":         {"Buyurtma topshirildi. Xaridingiz uchun rahmat.", "Заказ выдан. Спасибо за покупку."},
		"handover_unpaid":  {"Buyurtma topshirildi. To‘lov kutilmoqda.", "Заказ выдан. Ожидает оплаты."},
	}[kind]
	text := shop + "\n" + o.label + " · " + words[0] + "\n" + words[1]
	if kind == "created" || kind == "handover" || kind == "handover_unpaid" {
		text += o.people
	}
	return text
}
