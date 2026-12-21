package pricing

import (
	"math"
	"slices"
	"testing"
	"time"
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

func TestDiscounts(t *testing.T) {
	now := time.Unix(100, 0)
	b := Book{"cake": {"kg", "UZS", 18000000, map[string]Extra{"decor": {3000000, true}}}}
	ten := &Discount{BasisPoints: 1000, Starts: now, Ends: now.Add(time.Hour)}
	lines := []OrderLine{{"a", Selection{"cake", "kg", "1.25", []string{"decor"}}, ten}}
	q, err := b.CalculateDiscounted(lines, nil, now)
	total := q.Total + 2000000
	if err != nil || total != 24950000 || total/2 != 12475000 {
		t.Fatal(q, err)
	}
	for _, at := range []time.Time{now.Add(-1), ten.Ends} {
		if _, err := b.CalculateDiscounted(lines, nil, at); err == nil {
			t.Fatal(at)
		}
	}
	for _, bad := range []Discount{{}, {Minor: -1}, {Minor: 22950001}, {BasisPoints: 10001}, {Minor: 1, BasisPoints: 1}, {Ends: now}} {
		if _, err := b.CalculateDiscounted(lines, &bad, now); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestAllocation(t *testing.T) {
	b := Book{"v": {"pcs", "UZS", 1, nil}}
	line := func(id, n string) OrderLine { return OrderLine{id, Selection{"v", "pcs", n, nil}, nil} }
	lines := []OrderLine{line("b", "5"), line("a", "4"), line("z", "6")}
	lines[0].Discount = &Discount{BasisPoints: 1000} // 0.5 rounds to 1
	// Net weights 4,4,6. Two remaining units go to z then a.
	q, err := b.CalculateDiscounted(lines, &Discount{Minor: 2}, time.Unix(100, 0))
	if err != nil || q.Total != 12 || !slices.Equal(q.Lines, []int64{4, 3, 5}) {
		t.Fatal(q, err)
	}
	lines[1].ID = "b"
	if _, err := b.CalculateDiscounted(lines, nil, time.Now()); err == nil {
		t.Fatal("duplicate ID")
	}
	b["v"] = Rate{"pcs", "UZS", math.MaxInt64, nil}
	q, err = b.CalculateDiscounted([]OrderLine{line("a", "1")}, &Discount{BasisPoints: 10000}, time.Now())
	if err != nil || q.Total != 0 || q.Lines[0] != 0 {
		t.Fatal(q, err)
	}
}

func TestConfirm(t *testing.T) {
	now := time.Unix(100, 0)
	b := Book{"cake": {"kg", "UZS", 18000000, map[string]Extra{"decor": {3000000, true}}}}
	terms := Terms{Lines: []OrderLine{{"a", Selection{"cake", "kg", "1.25", []string{"decor"}}, &Discount{BasisPoints: 1000}}}, Delivery: 2000000, AdvanceBPS: 5000}
	e, err := b.Estimate(terms, now)
	if err != nil || e.Version == "" || e.Total != 24950000 || e.Advance != 12475000 || e.Merchandise.Gross[0] != 25500000 || e.Merchandise.LineDiscounts[0] != 2550000 {
		t.Fatal(e, err)
	}
	rate := b["cake"]
	rate.Minor += 800000
	b["cake"] = rate
	for _, version := range []string{"", "1", e.Version} {
		updated, err := b.Confirm(terms, now, version)
		if err != ErrPriceChanged || updated.Total != 25850000 || updated.Version == e.Version {
			t.Fatal(updated, err)
		}
		confirmed, err := b.Confirm(terms, now.Add(time.Second), updated.Version)
		if err != nil || confirmed.Total != updated.Total {
			t.Fatal(confirmed, err)
		}
	}
	terms.Delivery = math.MaxInt64
	if _, err := b.Confirm(terms, now, e.Version); err == nil || err == ErrPriceChanged {
		t.Fatal(err)
	}
}

func TestFractionalDiscountPartialReturn(t *testing.T) {
	book := Book{"cake": {Unit: "kg", Currency: "UZS", Minor: 101}}
	lines := []OrderLine{
		{ID: "returned", Selection: Selection{VariantID: "cake", Unit: "kg", Quantity: "0.25"}},
		{ID: "kept", Selection: Selection{VariantID: "cake", Unit: "kg", Quantity: "0.75"}},
	}
	q, err := book.CalculateDiscounted(lines, &Discount{Minor: 7}, time.Unix(100, 0))
	if err != nil {
		t.Fatal(err)
	}
	// Rounded gross amounts 25 and 76 receive 2 and 5 minor units of discount.
	if q.Total != 94 || !slices.Equal(q.Lines, []int64{23, 71}) || q.Total-q.Lines[0] != q.Lines[1] {
		t.Fatalf("partial return does not reconcile: %+v", q)
	}
}

func TestDiscreteQuantityAndAdvance(t *testing.T) {
	b := Book{"v": {Unit: "dona", Currency: "UZS", Minor: 100}}
	for _, q := range []string{"1.5", "01"} {
		if _, err := b.Calculate([]Selection{{"v", "dona", q, nil}}); err == nil {
			t.Fatal(q)
		}
	}
	terms := Terms{Lines: []OrderLine{{ID: "a", Selection: Selection{"v", "dona", "1.00", nil}}}, AdvanceMinor: 150}
	if e, err := b.Estimate(terms, time.Now()); err != nil || e.Advance != 100 {
		t.Fatal(e, err)
	}
	terms.AdvanceBPS = 5000
	if _, err := b.Estimate(terms, time.Now()); err == nil {
		t.Fatal("mixed advance")
	}
}
