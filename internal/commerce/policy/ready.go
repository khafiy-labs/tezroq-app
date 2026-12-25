package policy

import (
	"context"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Readiness is what the opening flow needs from the sale. Each list has the
// codes of what is missing, and an empty list means that the part works.
type Readiness struct{ Product, Terms, Bot []string }

// Ready checks the same facts as an opening of the store, without the tests.
func Ready(ctx context.Context, tx pgx.Tx, org, shop string) (Readiness, error) {
	out := Readiness{Product: []string{}, Terms: []string{}, Bot: []string{}}
	sales, err := store.LoadSales(ctx, tx, org, shop)
	if err != nil {
		return out, err
	}
	l, err := stateEditor{editor: editor{tx: tx, org: org, shop: shop}}.launch(ctx, sales)
	if err != nil {
		return out, err
	}
	switch {
	case l.hasProduct:
	case l.AnyProduct:
		out.Product = append(out.Product, "PRODUCT_NOT_ON_SALE")
	default:
		out.Product = append(out.Product, "PRODUCT_REQUIRED")
	}
	out.Terms = append(out.Terms, l.lacksTerms()...)
	switch status, issue := l.bot(); {
	case status == stepReady:
	case issue != "":
		out.Bot = append(out.Bot, issue)
	case status == stepTodo:
		out.Bot = append(out.Bot, "BOT_REQUIRED")
	default:
		out.Bot = append(out.Bot, "BOT_NOT_CONNECTED")
	}
	return out, nil
}

// lacksTerms names what the latest terms still need. A quote policy can be
// active without a way to receive and to pay, but a new store needs both.
func (l launch) lacksTerms() []string {
	switch {
	case l.latest.Version == 0:
		return []string{"TERMS_REQUIRED"}
	case len(l.latest.Issues) > 0:
		out := []string{}
		for _, issue := range l.latest.Issues {
			out = append(out, issue.Code)
		}
		return out
	case l.latest.Version != l.active.Version:
		return []string{"TERMS_NOT_ACTIVE"}
	case !l.active.Terms.Pickup && !l.active.Terms.Delivery:
		return []string{"FULFILLMENT_REQUIRED"}
	}
	// Every offered fulfillment needs a working payment, including guided quote stores.
	for _, way := range []string{Pickup, Delivery} {
		if !l.active.Offers(way) {
			continue
		}
		if way == Delivery && !l.delivers {
			return []string{"DELIVERY_RATES_REQUIRED"}
		}
		ready := false
		for _, rule := range l.active.Terms.Payments {
			if !slices.Contains(rule.Fulfillments, way) {
				continue
			}
			for _, m := range l.methods {
				if m.Name == rule.Method && m.Issue == "" && ((rule.Timing == Receipt && m.OnReceipt) || (rule.Timing != Receipt && m.Prepaid)) {
					ready = true
					break
				}
			}
		}
		if !ready {
			return []string{"PAYMENT_REQUIRED"}
		}
	}
	return nil
}

// Latest returns the newest terms, active or not. Version zero means none.
func Latest(ctx context.Context, tx pgx.Tx, org, shop string) (Policy, error) {
	_, latest, err := load(ctx, tx, org, shop)
	return latest, err
}

// SetPath saves the terms with another path and keeps the ways to receive and
// to pay. The new version is active at once when it has no issue.
func SetPath(ctx context.Context, tx pgx.Tx, r *http.Request, org, shop, user string, t Terms) error {
	e := editor{r: r, tx: tx, org: org, shop: shop, user: user}
	_, latest, err := load(ctx, tx, org, shop)
	if err != nil {
		return err
	}
	next := latest.Terms
	next.Path, next.Consultation = t.Path, t.Consultation
	if _, err = e.save(ctx, latest.Version, next); err != nil {
		return err
	}
	saved := Policy{Version: latest.Version + 1, Terms: next}
	if _, err = e.check(ctx, &saved); err != nil || len(saved.Issues) > 0 {
		return err
	}
	_, err = e.activate(ctx, saved.Version)
	return err
}
