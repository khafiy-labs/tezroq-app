package cart

import (
	"reflect"
	"testing"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
)

func TestSharedDraft(t *testing.T) {
	s := Service{Scope: Scope{"org", "store", "UZS"}, Book: pricing.Book{
		"a": {Unit: "kg", Currency: "UZS", Minor: 100, Extras: map[string]pricing.Extra{"box": {Minor: 20}}},
		"b": {Unit: "kg", Currency: "USD", Minor: 100},
	}}
	c, err := s.New()
	if err != nil {
		t.Fatal(err)
	}
	item := pricing.Selection{VariantID: "a", Unit: "kg", Quantity: "1", Extras: []string{"box"}}
	if err = s.Put(&c, "1", item); err != nil {
		t.Fatal(err)
	}
	item.Quantity = "1.5"
	if err = s.Put(&c, "1", item); err != nil {
		t.Fatal(err)
	}
	for _, scope := range []Scope{{"other", "store", "UZS"}, {"org", "other", "UZS"}, {"org", "store", "USD"}} {
		other := Service{Scope: scope, Book: s.Book}
		if other.Put(&c, "2", item) != ErrScope {
			t.Fatal(scope)
		}
		if _, err := other.Buyer(c); err != ErrScope {
			t.Fatal(scope)
		}
	}
	for _, bad := range []pricing.Selection{
		{VariantID: "b", Unit: "kg", Quantity: "1"},
		{VariantID: "a", Unit: "kg", Quantity: "0"},
		{VariantID: "a", Unit: "g", Quantity: "1"},
		{VariantID: "unknown", Unit: "kg", Quantity: "1"},
	} {
		if s.Put(&c, "2", bad) == nil {
			t.Fatal(bad)
		}
		if _, err := s.Manual([]ManualLine{{"1", bad}}); err == nil {
			t.Fatal(bad)
		}
	}
	manual, err := s.Manual([]ManualLine{{"1", item}})
	if err != nil {
		t.Fatal(err)
	}
	item.Extras[0] = "changed"
	buyer, err := s.Buyer(c)
	if err != nil || buyer.Source != "buyer" || manual.Source != "manual" || buyer.Estimate.Total != 180 {
		t.Fatal(buyer, err)
	}
	manual.Source = buyer.Source
	if !reflect.DeepEqual(buyer, manual) {
		t.Fatal(manual, buyer)
	}
	buyer.Lines[0].Selection.Extras[0] = "changed"
	s.Book["a"] = pricing.Rate{Unit: "kg", Currency: "UZS", Minor: 200, Extras: map[string]pricing.Extra{"box": {Minor: 20}}}
	if d, err := s.Buyer(c); err != nil || d.Estimate.Total != 330 {
		t.Fatal(d, err)
	}
}

func TestTransitions(t *testing.T) {
	f := OrderFacts{RequiredAdvance: 50, SlotAvailable: true}
	for _, from := range []string{"pending", "confirmed", "processing", "ready"} {
		if !f.permits(from, "cancelled", 100) {
			t.Fatal(from)
		}
	}
	if f.permits("pending", "confirmed", 100) || f.permits("confirmed", "ready", 100) || f.permits("completed", "cancelled", 100) {
		t.Fatal("invalid transition")
	}
	f.Paid = 50
	f.Quick = true
	f.Fulfillment = "delivered"
	if !f.permits("pending", "confirmed", 100) || !f.permits("confirmed", "ready", 100) || f.permits("ready", "completed", 100) {
		t.Fatal("advance or quick order")
	}
	f.Paid = 100
	if !f.permits("ready", "completed", 100) {
		t.Fatal("delivery")
	}
}
