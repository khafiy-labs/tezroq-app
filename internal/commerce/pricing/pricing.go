// Package pricing computes merchandise totals for catalog,
// cart, manual orders and checkout from a server-owned store price book.
package pricing

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"math/big"
	"regexp"
	"sort"
	"strings"
	"time"
)

type Book map[string]Rate // variant ID, including the default variant

// Rate holds minor units. A fixed price uses the same rate across variants.
type Rate struct {
	Unit, Currency string
	Minor          int64
	Extras         map[string]Extra
}

type Extra struct {
	Minor       int64
	OncePerLine bool
}

// Selection deliberately carries no client prices or totals.
type Selection struct {
	VariantID, Unit, Quantity string
	Extras                    []string
}

type Quote struct {
	Gross, LineDiscounts, OrderDiscounts []int64
	Currency                             string
	Lines                                []int64
	Total                                int64
}

var quantity = regexp.MustCompile(`^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$`)

func (b Book) Calculate(items []Selection) (Quote, error) {
	if len(items) == 0 {
		return Quote{}, errors.New("empty selection")
	}
	var q Quote
	total := new(big.Int)
	for _, item := range items {
		rate, ok := b[item.VariantID]
		if !ok || strings.TrimSpace(item.VariantID) == "" || strings.TrimSpace(rate.Currency) == "" || (q.Currency != "" && rate.Currency != q.Currency) {
			return Quote{}, errors.New("invalid variant or currency")
		}
		q.Currency = rate.Currency
		amount, err := rate.line(item)
		if err != nil {
			return Quote{}, err
		}
		total.Add(total, amount)
		if !total.IsInt64() {
			return Quote{}, errors.New("price overflow")
		}
		q.Lines = append(q.Lines, amount.Int64())
	}
	q.Total = total.Int64()
	return q, nil
}

func (r Rate) line(item Selection) (*big.Int, error) {
	if r.Minor < 0 || strings.TrimSpace(r.Unit) == "" || item.Unit != r.Unit || !quantity.MatchString(item.Quantity) {
		return nil, errors.New("invalid rate, unit or quantity")
	}
	qty, ok := new(big.Rat).SetString(item.Quantity)
	if !ok || qty.Sign() <= 0 || (r.Unit == "dona" || r.Unit == "piece" || r.Unit == "pcs") && !qty.IsInt() {
		return nil, errors.New("nonpositive quantity")
	}
	unit, once := big.NewInt(r.Minor), new(big.Int)
	seen := map[string]bool{}
	for _, id := range item.Extras {
		extra, ok := r.Extras[id]
		if !ok || seen[id] || extra.Minor < 0 {
			return nil, errors.New("invalid extra")
		}
		seen[id] = true
		target := unit
		if extra.OncePerLine {
			target = once
		}
		target.Add(target, big.NewInt(extra.Minor))
	}
	// Round once per line, half up. One-time extras are integral minor units.
	amount := new(big.Rat).Mul(qty, new(big.Rat).SetInt(unit))
	amount.Add(amount, big.NewRat(1, 2))
	rounded := new(big.Int).Quo(amount.Num(), amount.Denom())
	return rounded.Add(rounded, once), nil
}

// Discount is a server-selected rule. Exactly one value must be positive.
// Starts is inclusive, Ends exclusive. Zero timestamps are unbounded.
type Discount struct {
	Minor, BasisPoints int64
	Starts, Ends       time.Time
}

// A single optional rule per line and one per order prevent stacking.
type OrderLine struct {
	ID        string
	Selection Selection
	Discount  *Discount
}

func (d *Discount) amount(base int64, now time.Time) (int64, error) {
	if d == nil {
		return 0, nil
	}
	if now.IsZero() || (!d.Starts.IsZero() && now.Before(d.Starts)) || (!d.Ends.IsZero() && !now.Before(d.Ends)) {
		return 0, errors.New("inactive discount")
	}
	if d.Minor < 0 || d.Minor > base || d.BasisPoints < 0 || d.BasisPoints > 10000 || (d.Minor == 0) == (d.BasisPoints == 0) {
		return 0, errors.New("invalid discount")
	}
	if d.Minor != 0 {
		return d.Minor, nil
	}
	// Round the discount half up without overflowing the intermediate product.
	n := new(big.Int).Mul(big.NewInt(base), big.NewInt(d.BasisPoints))
	n.Add(n, big.NewInt(5000))
	return n.Quo(n, big.NewInt(10000)).Int64(), nil
}

// CalculateDiscounted returns net merchandise in input order, before delivery.
func (b Book) CalculateDiscounted(lines []OrderLine, order *Discount, now time.Time) (Quote, error) {
	items := make([]Selection, len(lines))
	seen := map[string]bool{}
	for i, l := range lines {
		if strings.TrimSpace(l.ID) == "" || seen[l.ID] {
			return Quote{}, errors.New("invalid line ID")
		}
		seen[l.ID] = true
		items[i] = l.Selection
	}
	q, err := b.Calculate(items)
	if err != nil {
		return Quote{}, err
	}
	for i, l := range lines {
		off, err := l.Discount.amount(q.Lines[i], now)
		if err != nil {
			return Quote{}, err
		}
		q.Gross = append(q.Gross, q.Lines[i])
		q.LineDiscounts = append(q.LineDiscounts, off)
		q.Lines[i] -= off
		q.Total -= off
	}
	off, err := order.amount(q.Total, now)
	if err != nil {
		return Quote{}, err
	}
	q.OrderDiscounts = make([]int64, len(lines))
	if off > 0 {
		q.allocate(lines, off)
	}
	return q, nil
}

func (q *Quote) allocate(lines []OrderLine, off int64) {
	type share struct {
		index     int
		remainder int64
	}
	ranks := make([]share, len(lines))
	left := off
	for i, net := range q.Lines {
		product := new(big.Int).Mul(big.NewInt(net), big.NewInt(off))
		whole, rem := new(big.Int).QuoRem(product, big.NewInt(q.Total), new(big.Int))
		q.OrderDiscounts[i] = whole.Int64()
		q.Lines[i] -= whole.Int64()
		left -= whole.Int64()
		ranks[i] = share{i, rem.Int64()}
	}
	sort.Slice(ranks, func(i, j int) bool {
		a, b := ranks[i], ranks[j]
		if a.remainder == b.remainder {
			return lines[a.index].ID < lines[b.index].ID
		}
		return a.remainder > b.remainder
	})
	for _, r := range ranks[:left] {
		q.OrderDiscounts[r.index]++
		q.Lines[r.index]--
	}
	q.Total -= off
}

var ErrPriceChanged = errors.New("PRICE_CHANGED")

// Terms are resolved by the server, including delivery in minor units.
type Terms struct {
	Lines                              []OrderLine
	Discount                           *Discount
	Delivery, AdvanceBPS, AdvanceMinor int64
}

type Estimate struct {
	Merchandise              Quote
	Delivery, Total, Advance int64
	Version                  string
}

// Estimate binds the version to the selections and their priced breakdown.
func (b Book) Estimate(t Terms, now time.Time) (Estimate, error) {
	q, err := b.CalculateDiscounted(t.Lines, t.Discount, now)
	if err != nil {
		return Estimate{}, err
	}
	if t.AdvanceMinor < 0 || t.AdvanceMinor > 0 && t.AdvanceBPS != 0 || t.Delivery < 0 || t.Delivery > math.MaxInt64-q.Total || t.AdvanceBPS < 0 || t.AdvanceBPS > 10000 {
		return Estimate{}, errors.New("invalid delivery or advance")
	}
	e := Estimate{Merchandise: q, Delivery: t.Delivery, Total: q.Total + t.Delivery}
	e.Advance = min(t.AdvanceMinor, e.Total)
	if t.AdvanceBPS > 0 {
		e.Advance, err = (&Discount{BasisPoints: t.AdvanceBPS}).amount(e.Total, now)
		if err != nil {
			return Estimate{}, err
		}
	}
	data, err := json.Marshal([]any{t, e})
	if err != nil {
		return Estimate{}, err
	}
	digest := sha256.Sum256(data)
	e.Version = hex.EncodeToString(digest[:])
	return e, nil
}

// Confirm recomputes from current server terms. On conflict present the
// returned estimate and wait for explicit acceptance of its version.
func (b Book) Confirm(t Terms, now time.Time, acceptedVersion string) (Estimate, error) {
	e, err := b.Estimate(t, now)
	if err == nil && acceptedVersion != e.Version {
		return e, ErrPriceChanged
	}
	return e, err
}
