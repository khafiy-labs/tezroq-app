package chat

import (
	"testing"
)

const (
	shopA = "20000000-0000-4000-8000-0000000000f1"
	order = "50000000-0000-4000-8000-0000000000f1"
)

// A message never goes to a store that the buyer did not clearly select.
func TestDecide(t *testing.T) {
	at := func(shop, order string, fresh bool, orders ...string) linked {
		return linked{Place{Shop: shop, Order: order}, fresh, orders, true}
	}
	// shut takes messages only about its orders.
	shut := func(shop string, orders ...string) linked {
		l := at(shop, "", false, orders...)
		l.asks = false
		return l
	}
	for name, tc := range map[string]struct {
		list        []linked
		shop, order string
		choices     int
	}{
		"unknown chat":             {},
		"one store":                {list: []linked{at("a", "", false)}, shop: "a"},
		"one store and order":      {list: []linked{at("a", "", false, "1")}, shop: "a", order: "1"},
		"several orders":           {list: []linked{at("a", "", false, "1", "2")}, choices: 3},
		"two stores":               {list: []linked{at("a", "", false), at("b", "", false)}, choices: 2},
		"old selection":            {list: []linked{at("a", "1", false, "1"), at("b", "", false)}, choices: 3},
		"selected order":           {list: []linked{at("a", "1", true), at("b", "", false, "2")}, shop: "a", order: "1"},
		"selected general":         {list: []linked{at("a", "", true, "1", "2")}, shop: "a"},
		"shut, several orders":     {list: []linked{shut("a", "1", "2")}, choices: 2},
		"shut, two stores":         {list: []linked{shut("a", "1"), at("b", "", false)}, choices: 2},
		"nobody takes a message":   {list: []linked{shut("a"), shut("b")}, shop: "a"},
		"old selection, one order": {list: []linked{at("a", "9", false, "1")}, shop: "a", order: "1"},
	} {
		got := decide(tc.list)
		if (got.Place != nil) != (tc.shop != "") || len(got.Choices) != tc.choices ||
			got.Place != nil && (got.Place.Shop != tc.shop || got.Place.Order != tc.order) {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

func TestButton(t *testing.T) {
	for _, id := range []string{"", order} {
		data := Place{Shop: shopA, Order: id}.Button()
		if len(data) > 64 || !IsButton(data) {
			t.Errorf("button %q", data)
		}
		if unpack(pack(id)) != id {
			t.Errorf("%q does not survive", id)
		}
	}
	for _, bad := range []string{"", "x", "!!", pack(shopA) + "AA"} {
		if unpack(bad) != "" {
			t.Errorf("accepted %q", bad)
		}
	}
}
