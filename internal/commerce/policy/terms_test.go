package policy

import (
	"regexp"
	"slices"
	"testing"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
)

func number(n int64) *int64 { return &n }

func TestIssues(t *testing.T) {
	methods := []payment.Method{{Name: "cash", OnReceipt: true}, {Name: "transfer", Prepaid: true}, {Name: "click", Prepaid: true, Issue: "PROVIDER_UNAVAILABLE"}}
	pickup := []string{Pickup}
	cash := Rule{Method: "cash", Timing: Receipt, Fulfillments: pickup}
	advance := func(percent, minor *int64) Terms {
		return Terms{Path: Direct, Pickup: true, Payments: []Rule{{Method: "transfer", Timing: Advance, Percent: percent, Minor: minor, Fulfillments: pickup}}}
	}
	for name, c := range map[string]struct {
		terms Terms
		want  []Issue
		has   facts
	}{
		"empty":               {Terms{}, []Issue{{"PATH_REQUIRED", "terms.path"}, {"FULFILLMENT_REQUIRED", "terms.pickup"}}, facts{point: true}},
		"cash":                {Terms{Path: Direct, Pickup: true, Payments: []Rule{cash}}, nil, facts{point: true}},
		"no point":            {Terms{Path: Direct, Pickup: true, Payments: []Rule{cash}}, []Issue{{"PICKUP_POINT_REQUIRED", "terms.pickup"}}, facts{}},
		"no price":            {Terms{Path: Direct, Pickup: true, Payments: []Rule{cash}}, []Issue{{"PRICE_REQUIRED", "terms.path"}}, facts{point: true, unpriced: true}},
		"quote without price": {Terms{Path: Quote, Consultation: true}, nil, facts{unpriced: true}},
		"no payment":          {Terms{Path: Direct, Pickup: true}, []Issue{{"PAYMENT_REQUIRED", "terms.pickup"}}, facts{point: true}},
		"no rates":            {Terms{Path: Direct, Delivery: true, Payments: []Rule{{Method: "cash", Timing: Receipt, Fulfillments: []string{Delivery}}}}, []Issue{{"DELIVERY_RATES_REQUIRED", "terms.delivery"}}, facts{point: true}},
		"quote":               {Terms{Path: Quote, Consultation: true}, nil, facts{point: true}},
		"quote alone":         {Terms{Path: Quote}, []Issue{{"CONSULTATION_REQUIRED", "terms.consultation"}}, facts{point: true}},
		"cash first":          {Terms{Path: Direct, Pickup: true, Payments: []Rule{{Method: "cash", Timing: Full, Fulfillments: pickup}}}, []Issue{{"TIMING_NOT_SUPPORTED", "terms.payments[0].timing"}}, facts{point: true}},
		"transfer later":      {Terms{Path: Direct, Pickup: true, Payments: []Rule{{Method: "transfer", Timing: Receipt, Fulfillments: pickup}}}, []Issue{{"TIMING_NOT_SUPPORTED", "terms.payments[0].timing"}}, facts{point: true}},
		"click":               {Terms{Path: Direct, Pickup: true, Payments: []Rule{{Method: "click", Timing: Full, Fulfillments: pickup}}}, []Issue{{"PROVIDER_UNAVAILABLE", "terms.payments[0].method"}}, facts{point: true}},
		"twice":               {Terms{Path: Direct, Pickup: true, Payments: []Rule{cash, cash}}, []Issue{{"DUPLICATE_RULE", "terms.payments[1].fulfillments"}}, facts{point: true}},
		"percent":             {advance(number(99), nil), nil, facts{point: true}},
		"amount":              {advance(nil, number(1)), nil, facts{point: true}},
		"no advance":          {advance(nil, nil), []Issue{{"INVALID_ADVANCE", "terms.payments[0].percent"}}, facts{point: true}},
		"both":                {advance(number(1), number(1)), []Issue{{"INVALID_ADVANCE", "terms.payments[0].percent"}}, facts{point: true}},
		"whole percent":       {advance(number(100), nil), []Issue{{"INVALID_ADVANCE", "terms.payments[0].percent"}}, facts{point: true}},
		"percent for cash":    {Terms{Path: Direct, Pickup: true, Payments: []Rule{{Method: "cash", Timing: Receipt, Percent: number(5), Fulfillments: pickup}}}, []Issue{{"INVALID_ADVANCE", "terms.payments[0].percent"}}, facts{point: true}},
	} {
		if got := c.terms.issues(methods, c.has); !slices.Equal(got, c.want) {
			t.Errorf("%s: got %v, want %v", name, got, c.want)
		}
	}
}

func TestDue(t *testing.T) {
	const large = int64(9_000_000_000_000_000_000)
	for _, c := range []struct {
		rule        Rule
		total, want int64
	}{
		{Rule{Timing: Receipt}, 1000, 0},
		{Rule{Timing: Full}, 1000, 1000},
		{Rule{Timing: Advance, Percent: number(30)}, 1000, 300},
		{Rule{Timing: Advance, Percent: number(50)}, 101, 51},
		{Rule{Timing: Advance, Percent: number(33)}, 101, 33},
		{Rule{Timing: Advance, Percent: number(99)}, large, large / 100 * 99},
		{Rule{Timing: Advance, Minor: number(5000)}, 1000, 1000},
		{Rule{Timing: Advance, Minor: number(500)}, 1000, 500},
	} {
		if got := c.rule.Due(c.total); got != c.want {
			t.Errorf("%+v of %d: got %d, want %d", c.rule, c.total, got, c.want)
		}
	}
}

func TestOptionID(t *testing.T) {
	const shop, other = "20000000-0000-4000-8000-000000000001", "20000000-0000-4000-8000-000000000002"
	id := OptionID(shop, "payment", "cash")
	if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(id) {
		t.Fatal(id)
	}
	if id != OptionID(shop, "payment", "cash") || id == OptionID(other, "payment", "cash") || id == OptionID(shop, "payment", "click") || id == OptionID(shop, "fulfillment", "cash") {
		t.Fatal("the ID is not stable or not unique")
	}
}
