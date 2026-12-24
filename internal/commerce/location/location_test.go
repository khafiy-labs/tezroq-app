package location

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"
)

func TestConfirm(t *testing.T) {
	now := time.Date(2026, 12, 24, 10, 0, 0, 5, time.UTC)
	f := func(v float64) *float64 { return &v }
	for name, tc := range map[string]struct {
		in     *Input
		status string // Empty for a refused point.
	}{
		"no point":             {nil, Unconfirmed},
		"manual":               {&Input{Lat: f(41.311081), Lng: f(69.240562), Source: Manual, Confirmed: true}, Confirmed},
		"edges":                {&Input{Lat: f(-90), Lng: f(180), Source: Manual, Confirmed: true}, Confirmed},
		"on the equator":       {&Input{Lat: f(0), Lng: f(69), Source: Manual, Confirmed: true}, Confirmed},
		"gps":                  {&Input{Lat: f(41.3), Lng: f(69.2), Source: GPS, Accuracy: f(12), Confirmed: true}, Confirmed},
		"gps without accuracy": {&Input{Lat: f(41.3), Lng: f(69.2), Source: GPS, Confirmed: true}, Confirmed},
		"inaccurate gps":       {&Input{Lat: f(41.3), Lng: f(69.2), Source: GPS, Accuracy: f(850), Confirmed: true}, Approximate},
		"not confirmed":        {&Input{Lat: f(41.3), Lng: f(69.2), Source: Manual}, ""},
		"zero":                 {&Input{Lat: f(0), Lng: f(0), Source: Manual, Confirmed: true}, ""},
		"almost zero":          {&Input{Lat: f(1e-9), Lng: f(-1e-9), Source: Manual, Confirmed: true}, ""},
		"no longitude":         {&Input{Lat: f(41.3), Source: Manual, Confirmed: true}, ""},
		"latitude range":       {&Input{Lat: f(90.1), Lng: f(69.2), Source: Manual, Confirmed: true}, ""},
		"longitude range":      {&Input{Lat: f(41.3), Lng: f(-180.1), Source: Manual, Confirmed: true}, ""},
		"not a number":         {&Input{Lat: f(math.NaN()), Lng: f(69.2), Source: Manual, Confirmed: true}, ""},
		"infinite":             {&Input{Lat: f(41.3), Lng: f(math.Inf(1)), Source: Manual, Confirmed: true}, ""},
		"unknown source":       {&Input{Lat: f(41.3), Lng: f(69.2), Source: "ip", Confirmed: true}, ""},
		"manual accuracy":      {&Input{Lat: f(41.3), Lng: f(69.2), Source: Manual, Accuracy: f(5), Confirmed: true}, ""},
		"negative accuracy":    {&Input{Lat: f(41.3), Lng: f(69.2), Source: GPS, Accuracy: f(-1), Confirmed: true}, ""},
		"accuracy NaN":         {&Input{Lat: f(41.3), Lng: f(69.2), Source: GPS, Accuracy: f(math.NaN()), Confirmed: true}, ""},
	} {
		p, err := tc.in.Confirm(now)
		if (err != nil) != (tc.status == "") {
			t.Errorf("%s: %v", name, err)
		}
		if err == nil && p.Status() != tc.status {
			t.Errorf("%s: got %s", name, p.Status())
		}
		if p != nil && p.ConfirmedAt != now.Truncate(time.Second) {
			t.Errorf("%s: the time is not from the server", name)
		}
	}
}

func TestShow(t *testing.T) {
	for want, view := range map[string]*View{
		`null`:                     Show(&Point{Lat: 41}, false),
		`{"status":"unconfirmed"}`: Show(nil, true),
	} {
		if raw, err := json.Marshal(view); err != nil || string(raw) != want {
			t.Errorf("got %s want %s", raw, want)
		}
	}
	if raw, _ := json.Marshal(Show(&Point{Lat: 41.5, Lng: 69.5, Source: Manual}, true)); !strings.HasPrefix(string(raw), `{"status":"confirmed","lat":41.5,"lng":69.5,"source":"manual",`) {
		t.Error(string(raw))
	}
}
