package pricing

import (
	"math"
	"testing"
)

func TestCalculate(t *testing.T) {
	b := Book{
		"cake":    {"kg", "UZS", 18000000, map[string]Extra{"decor": {3000000, true}}},
		"default": {"pcs", "UZS", 100, nil},
		"large":   {"pcs", "UZS", 150, map[string]Extra{"wrap": {25, false}}},
	}
	items := []Selection{{"cake", "kg", "1.25", []string{"decor"}}, {"default", "pcs", "2", nil}, {"large", "pcs", "3", []string{"wrap"}}}
	q, err := b.Calculate(items)
	if err != nil || q.Currency != "UZS" || q.Total != 25500725 || len(q.Lines) != 3 || q.Lines[0] != 25500000 || q.Lines[1] != 200 || q.Lines[2] != 525 {
		t.Fatal(q, err)
	}
}

func TestRoundEachLine(t *testing.T) {
	b := Book{"v": {"kg", "UZS", 500000, nil}}
	item := Selection{"v", "kg", "0.000001", nil}
	q, err := b.Calculate([]Selection{item, item})
	if err != nil || q.Total != 2 {
		t.Fatal(q, err)
	}
}

func TestReject(t *testing.T) {
	b := Book{"v": {"kg", "UZS", math.MaxInt64, map[string]Extra{"x": {0, false}, "bad": {-1, true}}}, "foreign": {"kg", "USD", 1, nil}, "negative": {"kg", "UZS", -1, nil}}
	good := Selection{"v", "kg", "1", nil}
	for _, qty := range []string{"0", "-1", "1e2", "1/2", "0.0000001", "100000000000000", "2"} {
		item := good
		item.Quantity = qty
		if _, err := b.Calculate([]Selection{item}); err == nil {
			t.Error(qty)
		}
	}
	for _, items := range [][]Selection{nil, {good, good}, {good, {"foreign", "kg", "1", nil}}, {{"negative", "kg", "1", nil}}, {{"missing", "kg", "1", nil}}, {{"v", "g", "1", nil}}, {{"v", "kg", "1", []string{"x", "x"}}}, {{"v", "kg", "1", []string{"bad"}}}, {{"v", "kg", "1", []string{"unknown"}}}} {
		if _, err := b.Calculate(items); err == nil {
			t.Error(items)
		}
	}
}
