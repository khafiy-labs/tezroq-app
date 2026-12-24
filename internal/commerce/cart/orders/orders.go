// Package orders is the interface other modules use to write orders. Callers
// authorize the actor and scope the transaction first.
package orders

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
)

// Order is a new pending order. An empty ID is generated.
type Order struct {
	ID, Actor, Key, Contact, Currency, Reservation, Source string
	Hash                                                   []byte
	Total, Advance, PolicyVersion                          int64
	PricingRevision, Branch                                string
	Media                                                  []string
	// Phone, Zone and Delivery describe a delivery. Leave them empty for pickup.
	Phone, Zone string
	Delivery    int64
	// Recipient is set only when another person receives the order.
	Recipient string
	// Comment is a wish of the buyer.
	Comment string
	// PaymentMethod is empty when nobody selected one. PaymentSnapshot is the
	// JSON of its terms and is set together with it.
	PaymentMethod   string
	PaymentSnapshot []byte
	// Reason and Address belong to the first history entry.
	Reason  string
	Address *string
	// Location is the confirmed point of the address, or nil.
	Location *location.Point
}

// Place inserts the order with its first history entry and publishes
// order.created.v1.
func Place(ctx context.Context, tx pgx.Tx, org, shop string, o Order) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,contact,currency,total,reservation_id,media_ids,source,policy_version,pricing_revision,branch_id,recipient_phone,delivery_zone,delivery_minor,required_advance,recipient_name,buyer_comment,payment_method,payment_snapshot)
 VALUES($1,$2,coalesce(nullif($3,'')::uuid,gen_random_uuid()),$4,$5,$6,$7,$8,$9,$10,coalesce($11::text[]::uuid[],'{}'),$12,$13,$14,$15,nullif($16,''),nullif($17,''),$18,$19,nullif($20,''),nullif($21,''),nullif($22,''),$23::jsonb) RETURNING id::text`,
		org, shop, o.ID, o.Actor, o.Key, o.Hash, o.Contact, o.Currency, o.Total, o.Reservation, o.Media, o.Source, o.PolicyVersion, o.PricingRevision, o.Branch, o.Phone, o.Zone, o.Delivery, o.Advance, o.Recipient, o.Comment, o.PaymentMethod, o.PaymentSnapshot).Scan(&id)
	if err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,address,location) VALUES($1,$2,$3,1,$4,'pending',$5,$6,$7::jsonb)`, org, shop, id, o.Actor, o.Reason, o.Address, o.Location)
	if err != nil {
		return "", err
	}
	return id, outbox.Publish(ctx, tx, org, shop, "order.created.v1", id)
}

// RequireStockReview flags a paid order whose stock hold expired and publishes
// order.stock_review_required.v1. An order already under review is left alone.
// The caller holds the order row lock.
func RequireStockReview(ctx context.Context, tx pgx.Tx, org, shop, order string) error {
	tag, err := tx.Exec(ctx, `UPDATE tezroq.orders o SET stock_review_at=clock_timestamp()
 FROM tezroq.reservations r
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id=$3 AND o.stock_review_at IS NULL
 AND (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id)
 AND (r.status='released' OR (r.status='active' AND r.expires_at<=clock_timestamp()))`, org, shop, order)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	return outbox.Publish(ctx, tx, org, shop, "order.stock_review_required.v1", order)
}

// ReceiptReviewed appends a financial audit event without changing fulfillment.
// The caller owns the order lock, so a concurrent status change cannot race it.
func ReceiptReviewed(ctx context.Context, tx pgx.Tx, org, shop, order, actor, decision string) error {
	_, err := tx.Exec(ctx, `INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,previous_status,reason,address,location,assignee,internal_note,refund_required)
 SELECT organization_id,store_id,order_id,version+1,$4,status,status,$5,address,location,assignee,internal_note,refund_required
 FROM tezroq.order_history WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 ORDER BY version DESC LIMIT 1`, org, shop, order, actor, "receipt_"+decision)
	return err
}
