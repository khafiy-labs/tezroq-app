// Package pricing computes pre-discount merchandise totals for catalog,
// cart, manual orders and checkout from a server-owned store price book.
package pricing

import (
	"errors"
	"math/big"
	"regexp"
	"strings"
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
	Currency string
	Lines    []int64
	Total    int64
}

var quantity = regexp.MustCompile(`^[0-9]{1,14}(\.[0-9]{1,6})?$`)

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
	if !ok || qty.Sign() <= 0 {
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
