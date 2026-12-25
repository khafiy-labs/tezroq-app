// Package orders is the interface other modules use to write orders. Callers
// authorize the actor and scope the transaction first.
package orders

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
)

// Label is the short name of an order for people. packages/ui/format.ts has the
// same format for the screens.
func Label(number int64) string { return "№" + strconv.FormatInt(number, 10) }

var search = regexp.MustCompile(`^(№|#|[Nn])?\s*([0-9]{1,18})$`)

// Search finds an order number in a search text and returns the text for the
// other columns. A number with a sign is only an order number. Digits without a
// sign can also be a part of a phone, and eight digits after # can be the end of
// an ID from an old message.
func Search(text string) (string, *int64) {
	match := search.FindStringSubmatch(text)
	if match == nil {
		return text, nil
	}
	number, err := strconv.ParseInt(match[2], 10, 64)
	if err != nil {
		return text, nil
	}
	if match[1] != "" && (match[1] != "#" || len(match[2]) < 8) {
		text = Label(number)
	}
	return text, &number
}

// Numbers returns the number of each order of the store by its ID.
func Numbers(ctx context.Context, tx pgx.Tx, org, shop string, ids []string) (map[string]int64, error) {
	out := make(map[string]int64, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := dbsql.New(tx).ListOrderNumbers(ctx, dbsql.ListOrderNumbersParams{OrganizationID: org, StoreID: shop, IDs: ids})
	for _, row := range rows {
		out[row.ID] = row.Number
	}
	return out, err
}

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
	// PickupPoint is the JSON of where and when the buyer takes the order, or nil.
	PickupPoint []byte
	// Reason and Address belong to the first history entry.
	Reason  string
	Address *string
	// Location is the confirmed point of the address, or nil.
	Location *location.Point
}

// Place inserts the order with its first history entry and publishes
// order.created.v1.
func Place(ctx context.Context, tx pgx.Tx, org, shop string, o Order) (string, error) {
	q := dbsql.New(tx)
	id, err := q.CreateOrder(ctx, dbsql.CreateOrderParams{
		OrganizationID: org, StoreID: shop, ID: o.ID, ActorID: o.Actor, RequestKey: o.Key, RequestHash: o.Hash, Contact: o.Contact, Currency: o.Currency,
		Total: o.Total, ReservationID: o.Reservation, MediaIDs: o.Media, Source: &o.Source, PolicyVersion: &o.PolicyVersion, PricingRevision: &o.PricingRevision,
		BranchID: o.Branch, RecipientPhone: o.Phone, DeliveryZone: o.Zone, DeliveryMinor: o.Delivery, RequiredAdvance: o.Advance,
		RecipientName: o.Recipient, BuyerComment: o.Comment, PaymentMethod: o.PaymentMethod, PaymentSnapshot: o.PaymentSnapshot, PickupPoint: o.PickupPoint,
	})
	if err != nil {
		return "", err
	}
	err = q.StartOrderHistory(ctx, dbsql.StartOrderHistoryParams{OrganizationID: org, StoreID: shop, OrderID: id, ActorID: o.Actor, Reason: o.Reason, Address: o.Address, Location: o.Location})
	if err != nil {
		return "", err
	}
	return id, outbox.Publish(ctx, tx, org, shop, "order.created.v1", id)
}

// RequireStockReview flags a paid order whose stock hold expired and publishes
// order.stock_review_required.v1. An order already under review is left alone.
// The caller holds the order row lock.
func RequireStockReview(ctx context.Context, tx pgx.Tx, org, shop, order string) error {
	flagged, err := dbsql.New(tx).FlagStockReview(ctx, dbsql.FlagStockReviewParams{OrganizationID: org, StoreID: shop, ID: order})
	if err != nil || flagged == 0 {
		return err
	}
	return outbox.Publish(ctx, tx, org, shop, "order.stock_review_required.v1", order)
}

// ReceiptReviewed appends a financial audit event without changing fulfillment.
// The caller owns the order lock, so a concurrent status change cannot race it.
func ReceiptReviewed(ctx context.Context, tx pgx.Tx, org, shop, order, actor, decision string) error {
	return dbsql.New(tx).AddReceiptReview(ctx, dbsql.AddReceiptReviewParams{ActorID: actor, Reason: "receipt_" + decision, OrganizationID: org, StoreID: shop, OrderID: order})
}

// ResolveRefundReview clears the open stock decision task only for a fully
// refunded cancelled order. It does not reopen the order or change stock.
func ResolveRefundReview(ctx context.Context, tx pgx.Tx, org, shop, order string) error {
	return dbsql.New(tx).ClearRefundedStockReview(ctx, dbsql.ClearRefundedStockReviewParams{OrganizationID: org, StoreID: shop, ID: order})
}

// QuoteItem is an explicitly agreed catalog line. The quote service has locked
// and checked the live variant before reserving it; order history keeps price
// and quantity even after further catalog edits.
type QuoteItem struct {
	Variant  string `json:"variant"`
	Unit     string `json:"unit"`
	Quantity string `json:"quantity"`
	Price    int64  `json:"price"`
	Gross    int64  `json:"gross"`
	Discount int64  `json:"discount"`
	N        int    `json:"n"`
}

func AddQuoteItems(ctx context.Context, tx pgx.Tx, org, shop, order string, items []QuoteItem) error {
	if len(items) == 0 {
		return nil
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return err
	}
	n, err := dbsql.New(tx).AddOrderItems(ctx, dbsql.AddOrderItemsParams{OrganizationID: org, StoreID: shop, OrderID: order, Lines: raw})
	if err == nil && n != int64(len(items)) {
		return errors.New("quote catalog line changed")
	}
	return err
}
