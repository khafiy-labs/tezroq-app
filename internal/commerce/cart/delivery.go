package cart

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// DeliveryRates comes from the authorized store. A non-nil zone map
// replaces the flat rate. Zero FreeFrom disables the threshold.
type DeliveryRates struct {
	Flat, FreeFrom int64
	Zones          map[string]int64
	checked, known bool
}

type Delivery struct{ Zone, Phone string }

var ErrDelivery = errors.New("invalid delivery selection")

func decodeDeliveryRates(raw []byte) DeliveryRates {
	var d DeliveryRates
	if json.Unmarshal(raw, &d) != nil {
		return DeliveryRates{checked: true}
	}
	d.checked = true
	d.known = policy.DeliveryRatesAvailable(raw)
	return d
}
func (rates DeliveryRates) fee(zone string, merchandise int64) (int64, error) {
	if rates.checked && !rates.known {
		return 0, ErrDelivery
	}
	fee := rates.Flat
	if rates.Zones != nil {
		var ok bool
		fee, ok = rates.Zones[zone]
		if !ok || strings.TrimSpace(zone) == "" {
			return 0, ErrDelivery
		}
	} else if zone != "" {
		return 0, ErrDelivery
	}
	if fee < 0 || rates.FreeFrom < 0 {
		return 0, ErrDelivery
	}
	if rates.FreeFrom > 0 && merchandise >= rates.FreeFrom {
		return 0, nil
	}
	return fee, nil
}

// QuoteCheckout recomputes the accepted price from server rates and net lines.
// A nil Delivery selects pickup at the warehouse branch.
func (s Service) QuoteCheckout(r CheckoutRequest, now time.Time) (pricing.Estimate, error) {
	if r.Draft.Scope != s.Scope {
		return pricing.Estimate{}, ErrScope
	}
	terms := pricing.Terms{AdvanceBPS: s.AdvanceBPS, AdvanceMinor: s.AdvanceMinor, Lines: r.Draft.Lines}
	if d := r.Delivery; d != nil {
		if strings.TrimSpace(r.Address) == "" {
			return pricing.Estimate{}, ErrDelivery
		}
		if _, err := customer.NormalizePhone(d.Phone); err != nil {
			return pricing.Estimate{}, err
		}
		q, err := s.Book.CalculateDiscounted(terms.Lines, nil, now)
		if err != nil {
			return pricing.Estimate{}, err
		}
		terms.Delivery, err = s.Rates.fee(d.Zone, q.Total)
		if err != nil {
			return pricing.Estimate{}, err
		}
	}
	return s.Book.Estimate(terms, now)
}

type CourierContact struct {
	Phone, Address, Name string
	// Location belongs to the current address. It is nil after an edit without a point.
	Location *location.Point
}

// AssignedContact returns only the current task destination for the session actor.
func (s Service) AssignedContact(ctx context.Context, t pgx.Tx, actor, id string) (CourierContact, error) {
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	var c CourierContact
	if err := store.Scope(ctx, t, actor, org, shop); err != nil {
		return c, err
	}
	m, err := access.Load(ctx, t, org, shop, actor)
	if err != nil {
		return c, err
	}
	row, err := dbsql.New(t).GetCourierContact(ctx, dbsql.GetCourierContactParams{OrganizationID: org, StoreID: shop, ID: id, Assignee: actor})
	if err != nil {
		return c, err
	}
	if !m.Can(access.DeliveryRead, access.Target{BranchID: row.BranchID, AssigneeID: actor}) {
		return CourierContact{}, pgx.ErrNoRows
	}
	receiver := customer.PeopleOf(row.Contact, row.RecipientName, row.RecipientPhone).Recipient
	return CourierContact{Phone: row.RecipientPhone, Address: row.Address, Name: receiver.Name, Location: row.Location}, nil
}
