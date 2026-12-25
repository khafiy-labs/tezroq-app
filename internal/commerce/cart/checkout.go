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
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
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
	// PaymentOption and FulfillmentOption are what the server offered. Staff can
	// sell without them, a buyer cannot.
	PaymentOption     string `json:",omitempty"`
	FulfillmentOption string `json:",omitempty"`
	// buyer skips the membership check for a verified buyer session.
	buyer bool
	// trial is a test that the caller rolls back. It works in a closed store.
	trial bool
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
		q := dbsql.New(t)
		locked, err := q.TryLockKey(ctx, strings.Join([]string{org, shop, actor, "checkout", key}, "/"))
		if err != nil {
			return err
		}
		if !locked {
			return ErrPending
		}
		prior, err := q.FindOrderByKey(ctx, dbsql.FindOrderByKeyParams{OrganizationID: org, StoreID: shop, ActorID: actor, RequestKey: key})
		if err == nil {
			if !bytes.Equal(prior.RequestHash, hash[:]) {
				return ErrConflict
			}
			id = prior.ID
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if sales, err := store.HoldSales(ctx, t, org, shop); err != nil {
			return err
		} else if !sales.Orders() && !r.trial {
			return store.ErrClosed
		}
		settings, err := q.GetCheckoutStore(ctx, dbsql.GetCheckoutStoreParams{OrganizationID: org, ID: shop})
		if err != nil {
			return err
		}
		if s.Rates.checked || r.buyer {
			s.Rates = decodeDeliveryRates(settings.DeliveryRates)
		}
		currency, version := settings.Currency, settings.SettingsVersion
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
		if priced, _, _ := strings.Cut(r.PricingRevision, "."); estimate.Version != priced {
			return pricing.ErrPriceChanged
		}
		advance := estimate.Advance
		var method string
		var terms []byte
		ttl := 15 * time.Minute
		if r.buyer || r.PaymentOption != "" || r.FulfillmentOption != "" {
			// The offer is read again here, so an old screen cannot order by it.
			current, err := loadOffer(ctx, t, s.Scope, settings)
			if err != nil {
				return err
			}
			choice, err := current.choose(r, estimate)
			if err != nil {
				return err
			}
			if choice != nil {
				method = choice.method.Name
				deadlines := current.policy.Terms.EffectiveDeadlines()
				ttl = deadlines.Hold(method)
				encoded, err := json.Marshal(deadlines)
				if err != nil {
					return err
				}
				if terms, err = choice.method.Snapshot(payment.Agreement{Option: choice.ID, Policy: current.policy.Version, Timing: choice.timing, Deadlines: encoded}); err != nil {
					return err
				}
				// The state machine confirms an order only after this payment.
				advance = choice.Due
			}
		}
		var phone, zone string
		var point []byte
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
		} else if settings.PickupAddress != "" {
			// A later edit of the store must not move an order that exists.
			if point, err = json.Marshal(pickupPoint{settings.PickupAddress, settings.PickupHours}); err != nil {
				return err
			}
		}
		if estimate.Merchandise.Currency != currency {
			return ErrScope
		}
		// A repeated request returned the prior order above. A test takes no place.
		if !r.trial {
			check := plan.Check{Action: plan.PlaceOrder}
			if !r.buyer {
				member, err := access.Load(ctx, t, org, shop, actor)
				if err != nil {
					return err
				}
				check.Member = &member
			}
			if err := plan.Authorize(ctx, t, org, shop, check); err != nil {
				return err
			}
		}
		err = store.AttachMedia(ctx, t, org, shop, actor, r.Media)
		if errors.Is(err, store.ErrMediaUnavailable) {
			return ErrForbidden
		}
		if err != nil {
			return err
		}
		if id, err = q.NewID(ctx); err != nil {
			return err
		}
		lines := make([]inventory.ReservationLine, len(r.Draft.Lines))
		for i, line := range r.Draft.Lines {
			lines[i] = inventory.ReservationLine{Key: fmt.Sprintf("checkout/%s/%d", id, i), Warehouse: r.Warehouse, Variant: line.Selection.VariantID, Quantity: line.Selection.Quantity}
		}
		reservation, err := stock.ReserveWithTTL(ctx, lines, r.Slot, ttl)
		if err != nil {
			return err
		}
		_, err = orders.Place(ctx, t, org, shop, orders.Order{
			ID: id, Actor: actor, Key: key, Hash: hash[:], Contact: r.Contact, Currency: currency, Total: estimate.Total, Advance: advance,
			Reservation: reservation, Media: r.Media, Source: r.Draft.Source, PolicyVersion: version, PricingRevision: estimate.Version, Branch: branch,
			Phone: phone, Zone: zone, Delivery: estimate.Delivery, Recipient: r.Recipient, Comment: r.Comment, Reason: "checkout", Address: &r.Address, Location: r.Location,
			PaymentMethod: method, PaymentSnapshot: terms, PickupPoint: point,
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
		Variant  string   `json:"variant"`
		Unit     string   `json:"unit"`
		Quantity string   `json:"quantity"`
		Extras   []string `json:"extras"`
		Price    int64    `json:"price"`
		Gross    int64    `json:"gross"`
		Discount int64    `json:"discount"`
		N        int      `json:"n"`
	}
	items := make([]row, len(d.Lines))
	for i, line := range d.Lines {
		x := line.Selection
		items[i] = row{x.VariantID, x.Unit, x.Quantity, x.Extras, book[x.VariantID].Minor, q.Gross[i], q.Gross[i] - q.Lines[i], i + 1}
	}
	lines, err := json.Marshal(items)
	if err != nil {
		return err
	}
	added, err := dbsql.New(t).AddOrderItems(ctx, dbsql.AddOrderItemsParams{OrderID: id, Lines: lines, OrganizationID: d.Scope.OrganizationID, StoreID: d.Scope.StoreID})
	if err != nil {
		return err
	}
	if added != int64(len(items)) {
		return ErrScope
	}
	return nil
}
