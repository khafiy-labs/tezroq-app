package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

var (
	ErrConflict  = errors.New("checkout key reused with different body")
	ErrForbidden = errors.New("order.create required")
	ErrConfig    = errors.New("checkout configuration changed")
	ErrPending   = errors.New("REQUEST_IN_PROGRESS")
)

// CheckoutRequest includes the server-prepared draft. Only its selections and
// source participate in the request hash, never a freshly computed estimate.
type CheckoutRequest struct {
	Slot       *inventory.SlotRequest `json:",omitempty"`
	httpHash   *[32]byte
	Delivery   *Delivery         `json:",omitempty"`
	CustomerID string            `json:",omitempty"`
	Profile    *customer.Profile `json:",omitempty"`
	Draft      Draft
	Address    string `json:",omitempty"`
	// Location is the point of a delivery that the buyer confirmed.
	Location                            *location.Point `json:",omitempty"`
	Warehouse, Contact, PricingRevision string
	SettingsVersion                     int64
	Media                               []string
	// Recipient is set only when another person receives the order.
	Recipient string `json:",omitempty"`
	// Comment is a wish of the buyer for this order.
	Comment string `json:",omitempty"`
	// PaymentMethod is empty for a sale without a selected method.
	PaymentMethod string `json:",omitempty"`
	// PaymentVersion is the version of the method settings that the buyer saw.
	PaymentVersion *int64 `json:",omitempty"`
	// buyer skips the membership check for a verified buyer session.
	buyer bool
}

// Checkout runs inside the caller's transaction. A savepoint protects callers
// that handle a rejection and continue. Publish the ID only after commit.
func (s Service) Checkout(ctx context.Context, tx pgx.Tx, actor, key string, r CheckoutRequest) (string, error) {
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	if r.Draft.Scope != s.Scope || (r.Draft.Source != "manual" && r.Draft.Source != "buyer") || strings.TrimSpace(key) == "" || len(key) > 128 || strings.TrimSpace(r.Contact) == "" {
		return "", ErrScope
	}
	r.Draft.Estimate = pricing.Estimate{}
	body, err := json.Marshal(r)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(body)
	if r.httpHash != nil {
		hash = *r.httpHash
	}
	var id string
	err = pgx.BeginFunc(ctx, tx, func(t pgx.Tx) error {
		authorize := inventory.AuthorizeOrder
		if r.buyer {
			authorize = inventory.AuthorizeBuyer
		}
		stock, err := authorize(ctx, t, actor, org, shop, r.Warehouse)
		if errors.Is(err, inventory.ErrDenied) {
			return ErrForbidden
		}
		if err != nil {
			return err
		}
		branch := stock.Branch()
		var locked bool
		if err = t.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))`, strings.Join([]string{org, shop, actor, "checkout", key}, "/")).Scan(&locked); err != nil {
			return err
		}
		if !locked {
			return ErrPending
		}
		var prior []byte
		err = t.QueryRow(ctx, `SELECT id,request_hash FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND request_key=$4`, org, shop, actor, key).Scan(&id, &prior)
		if err == nil {
			if !bytes.Equal(prior, hash[:]) {
				return ErrConflict
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		var currency string
		var version int64
		err = t.QueryRow(ctx, `SELECT currency,coalesce((SELECT max(version) FROM tezroq.settings_versions WHERE organization_id=$1 AND store_id=$2),0)
 FROM tezroq.stores WHERE organization_id=$1 AND id=$2`, org, shop).Scan(&currency, &version)
		if err != nil {
			return err
		}
		if currency != s.Scope.Currency || version != r.SettingsVersion {
			return ErrConfig
		}
		s.AdvanceBPS, s.AdvanceMinor, err = store.AdvancePolicy(ctx, t, org, shop, version)
		if err != nil {
			return err
		}
		estimate, err := s.QuoteCheckout(r, time.Now().UTC())
		if err != nil {
			return err
		}
		if estimate.Version != r.PricingRevision {
			return pricing.ErrPriceChanged
		}
		advance := estimate.Advance
		var terms []byte
		if r.PaymentMethod != "" {
			choice, err := payment.Select(ctx, t, org, shop, r.PaymentMethod, r.PaymentVersion, estimate.Total, estimate.Advance)
			if err != nil {
				return err
			}
			if terms, err = choice.Snapshot(); err != nil {
				return err
			}
			// The state machine confirms an order only after this payment.
			advance = choice.Due
		}
		var phone, zone string
		buyerAddress := r.Address
		if r.Delivery == nil && r.Location != nil {
			return ErrDelivery
		}
		if r.Delivery != nil {
			phone, err = customer.NormalizePhone(r.Delivery.Phone)
			if err != nil {
				return err
			}
			zone = r.Delivery.Zone
			buyerAddress = ""
		}
		if estimate.Merchandise.Currency != currency {
			return ErrScope
		}
		err = store.AttachMedia(ctx, t, org, shop, actor, r.Media)
		if errors.Is(err, store.ErrMediaUnavailable) {
			return ErrForbidden
		}
		if err != nil {
			return err
		}
		if err = t.QueryRow(ctx, "SELECT gen_random_uuid()").Scan(&id); err != nil {
			return err
		}
		lines := make([]inventory.ReservationLine, len(r.Draft.Lines))
		for i, line := range r.Draft.Lines {
			lines[i] = inventory.ReservationLine{Key: fmt.Sprintf("checkout/%s/%d", id, i), Warehouse: r.Warehouse, Variant: line.Selection.VariantID, Quantity: line.Selection.Quantity}
		}
		reservation, err := stock.Reserve(ctx, lines, r.Slot)
		if err != nil {
			return err
		}
		_, err = orders.Place(ctx, t, org, shop, orders.Order{
			ID: id, Actor: actor, Key: key, Hash: hash[:], Contact: r.Contact, Currency: currency, Total: estimate.Total, Advance: advance,
			Reservation: reservation, Media: r.Media, Source: r.Draft.Source, PolicyVersion: version, PricingRevision: estimate.Version, Branch: branch,
			Phone: phone, Zone: zone, Delivery: estimate.Delivery, Recipient: r.Recipient, Comment: r.Comment, Reason: "checkout", Address: &r.Address, Location: r.Location,
			PaymentMethod: r.PaymentMethod, PaymentSnapshot: terms,
		})
		if err != nil {
			return err
		}
		if err = customer.Record(ctx, t, org, shop, id, r.CustomerID, r.Draft.Source, r.Contact, buyerAddress, r.Profile); err != nil {
			return err
		}
		return saveItems(ctx, t, id, r.Draft, estimate.Merchandise, s.Book)
	})
	if err != nil {
		return "", err
	}
	return id, nil
}

func saveItems(ctx context.Context, t pgx.Tx, id string, d Draft, q pricing.Quote, book pricing.Book) error {
	type row struct {
		Variant, Unit, Quantity string
		Extras                  []string
		Price, Gross, Discount  int64
		N                       int
	}
	items := make([]row, len(d.Lines))
	for i, line := range d.Lines {
		x := line.Selection
		items[i] = row{x.VariantID, x.Unit, x.Quantity, x.Extras, book[x.VariantID].Minor, q.Gross[i], q.Gross[i] - q.Lines[i], i + 1}
	}
	tag, err := t.Exec(ctx, `INSERT INTO tezroq.order_items
 (organization_id,store_id,order_id,line_no,variant_id,name,sku,combination,cost_minor,unit,quantity,selected_fields,unit_price,gross,discount)
 SELECT v.organization_id,v.store_id,$3,x."N",v.id,p.name,v.sku,v.combination,p.cost_minor,x."Unit",x."Quantity",coalesce(x."Extras",'{}'),x."Price",x."Gross",x."Discount"
 FROM jsonb_to_recordset($4::jsonb) x("Variant" uuid,"Unit" text,"Quantity" numeric,"Extras" text[],"Price" bigint,"Gross" bigint,"Discount" bigint,"N" int)
 JOIN tezroq.variants v ON v.organization_id=$1 AND v.store_id=$2 AND v.id=x."Variant"
 JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
 WHERE p.status='published' FOR SHARE OF p`, d.Scope.OrganizationID, d.Scope.StoreID, id, items)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != int64(len(items)) {
		return ErrScope
	}
	return nil
}
