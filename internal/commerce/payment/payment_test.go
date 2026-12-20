package payment

import "testing"

func TestCallback(t *testing.T) {
	f := Fake{Recorder{Store: "shop"}, make([]byte, 32)}
	a := Amount{"order", "UZS", 100}
	e := Event{a, "shop", "tx", "succeeded"}
	if !f.valid(a, e, f.Sign(e)) || f.valid(a, e, nil) {
		t.Fatal("signature check")
	}
	for _, change := range []func(*Event){
		func(x *Event) { x.Merchant = "other" },
		func(x *Event) { x.Currency = "USD" },
		func(x *Event) { x.Minor++ },
		func(x *Event) { x.Order = "other" },
		func(x *Event) { x.Status = "pending" },
	} {
		bad := e
		change(&bad)
		if f.valid(a, bad, f.Sign(bad)) {
			t.Errorf("accepted %+v", bad)
		}
	}
}
