// Package cart prepares buyer and manual orders without reserving inventory.
package cart

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
)

type Scope struct{ OrganizationID, StoreID, Currency string }

// Service is built from the authorized store and its server-side price book.
type Service struct {
	AdvanceBPS, AdvanceMinor int64
	Scope                    Scope
	Book                     pricing.Book
	Rates                    DeliveryRates
	// Changed runs after each real change of a status, but not for a repeated request.
	Changed []StatusHook
}

type Cart struct {
	scope Scope
	lines []pricing.OrderLine
}

var ErrScope = errors.New("cart organization, store or currency mismatch")

func (s Service) New() (Cart, error) {
	for _, v := range []string{s.Scope.OrganizationID, s.Scope.StoreID, s.Scope.Currency} {
		if strings.TrimSpace(v) == "" {
			return Cart{}, ErrScope
		}
	}
	return Cart{scope: s.Scope}, nil
}

// Put replaces a line by ID. Failed edits leave the original cart intact.
func (s Service) Put(c *Cart, id string, item pricing.Selection) error {
	next := *c
	next.lines = slices.Clone(c.lines)
	item.Extras = slices.Clone(item.Extras)
	line := pricing.OrderLine{ID: id, Selection: item}
	i := slices.IndexFunc(next.lines, func(l pricing.OrderLine) bool { return l.ID == id })
	if i < 0 {
		next.lines = append(next.lines, line)
	} else {
		next.lines[i] = line
	}
	if _, err := s.prepare(next); err != nil {
		return err
	}
	*c = next
	return nil
}

type Draft struct {
	Source   string
	Scope    Scope
	Lines    []pricing.OrderLine
	Estimate pricing.Estimate
}

func (s Service) Buyer(c Cart) (Draft, error) {
	d, err := s.prepare(c)
	if err != nil {
		return Draft{}, err
	}
	d.Source = "buyer"
	return d, nil
}

type ManualLine struct {
	ID   string
	Item pricing.Selection
}

func (s Service) Manual(items []ManualLine) (Draft, error) {
	c, err := s.New()
	if err != nil {
		return Draft{}, err
	}
	for _, item := range items {
		c.lines = append(c.lines, pricing.OrderLine{ID: item.ID, Selection: item.Item})
	}
	d, err := s.prepare(c)
	if err != nil {
		return Draft{}, err
	}
	d.Source = "manual"
	return d, nil
}

func (s Service) prepare(c Cart) (Draft, error) {
	if c.scope != s.Scope || c.scope == (Scope{}) {
		return Draft{}, ErrScope
	}
	e, err := s.Book.Estimate(pricing.Terms{AdvanceBPS: s.AdvanceBPS, AdvanceMinor: s.AdvanceMinor, Lines: c.lines}, time.Now().UTC())
	if err != nil {
		return Draft{}, err
	}
	if e.Merchandise.Currency != c.scope.Currency {
		return Draft{}, ErrScope
	}
	lines := slices.Clone(c.lines)
	for i := range lines {
		lines[i].Selection.Extras = slices.Clone(lines[i].Selection.Extras)
	}
	return Draft{Scope: c.scope, Lines: lines, Estimate: e}, nil
}
