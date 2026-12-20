package industries

import (
	"testing"
	"time"
)

func TestFixtures(t *testing.T) {
	now := time.Unix(1000, 0)
	load := func(id string) Template {
		v, err := New(id, 1, "022d1751-4de2-40ff-88d5-11be2e736561", now)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	old := load("confectionery")
	old.Settings.Layers["template"]["made_to_order"] = false
	cake := load("confectionery")
	d := cake.Demo
	if d.Capacity-d.Booked != d.Quantity || (int64(d.Quantity)*d.UnitMinor+d.DecorationMinor)*int64(cake.Modules["prepayment"]["percent"].(int))/100 != 22500000 {
		t.Fatal(d)
	}
	cake.Modules["prepayment"]["percent"] = 25
	if old.Modules["prepayment"]["percent"] != 50 || old.Settings.Layers["template"]["made_to_order"] != false || cake.Settings.Layers["template"]["made_to_order"] != true {
		t.Fatal("shared settings")
	}
	shirt := load("clothing")
	if shirt.Demo.Available != 1 || shirt.Demo.UnitMinor != 24900000 || shirt.Settings.Layers["template"]["ttl"] != 900 {
		t.Fatal(shirt)
	}
	f := load("furniture")
	q := f.Demo.Quotes
	if q[0].AmountMinor != 400000000 || q[1].Version != 2 || !q[1].ValidUntil.After(now) || q[1].AmountMinor*int64(f.Modules["prepayment"]["percent"].(int))/100 != 135000000 {
		t.Fatal(q)
	}
	for _, id := range []string{"unknown", "clothing"} {
		if _, err := New(id, 1, "", now); err == nil {
			t.Fatal(id)
		}
	}
	if _, err := New("furniture", 2, "", now); err == nil {
		t.Fatal("unpublished revision")
	}
}
