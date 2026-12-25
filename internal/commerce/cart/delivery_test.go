package cart

import (
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
)

func TestDeliveryQuote(t *testing.T) {
	s := Service{Scope: Scope{"org", "shop", "UZS"}, Book: pricing.Book{"a": {Unit: "pcs", Currency: "UZS", Minor: 100}}, Rates: DeliveryRates{Flat: 10, FreeFrom: 101}}
	d, err := s.Manual([]ManualLine{{ID: "a", Item: pricing.Selection{VariantID: "a", Unit: "pcs", Quantity: "1"}}})
	if err != nil {
		t.Fatal(err)
	}
	r := CheckoutRequest{Draft: d}
	check := func(want int64) {
		t.Helper()
		q, err := s.QuoteCheckout(r, time.Now())
		if want < 0 {
			if err != ErrDelivery {
				t.Fatal("expected invalid selection", err)
			}
			return
		}
		if err != nil || q.Total != 100+want || q.Delivery != want || (q.Version == d.Estimate.Version) != (want == 0) {
			t.Fatal(q, err)
		}
	}
	check(0)
	r.Delivery = &Delivery{Phone: "900000001"}
	check(-1)
	r.Address = "destination"
	check(10)
	s.Rates.Zones = map[string]int64{"east": 20}
	check(-1)
	r.Delivery.Zone = "east"
	check(20)
	s.Rates.FreeFrom = 100
	check(0)
	s.Rates.FreeFrom = 99
	check(0)
	r.Delivery.Zone = "west"
	check(-1)
}

func TestUnknownDeliveryNotFree(t *testing.T) {
	for _, raw := range []string{`{}`, `{"FreeFrom":100}`, `{"Flat":null}`, `{"Zones":{}}`, `{"Zones":{"Toshkent":null}}`, `{"Zones":{"Toshkent":-1}}`} {
		rate := decodeDeliveryRates([]byte(raw))
		if rate.known {
			t.Fatalf("unknown tariff shown: %s", raw)
		}
		if _, err := rate.fee("", 10); err != ErrDelivery {
			t.Fatalf("unknown rate accepted %s %v", raw, err)
		}
	}
	for _, raw := range []string{`{"Flat":0}`, `{"Zones":{"Samarqand":0}}`, `{"Flat":100,"FreeFrom":200}`} {
		if !decodeDeliveryRates([]byte(raw)).known {
			t.Fatal("explicit rate not available", raw)
		}
	}
}
