package quote

import (
	"math"
	"testing"
)

func TestAdvance(t *testing.T) {
	if Advance(math.MaxInt64, 100) != math.MaxInt64 || Advance(1, 49) != 0 || Advance(1, 50) != 1 {
		t.Fatal("expected half-up advance without overflow")
	}
}

func TestIndividualDue(t *testing.T) {
	fixed := int64(9000000)
	fractional := int64(9000001)
	zero := int64(0)
	for _, c := range []struct {
		name            string
		total, delivery int64
		timing, basis   string
		p               int
		fixed           *int64
		want            int64
		bad             bool
	}{
		{"D15 lower", 10000100, 0, "advance", "total", 30, nil, 3000000, false},
		{"D15 upper", 10000500, 0, "advance", "total", 30, nil, 3000200, false},
		{"D16 total", 32000000, 2000000, "advance", "total", 30, nil, 9600000, false},
		{"merchandise", 32000000, 2000000, "advance", "merchandise", 30, nil, 9000000, false},
		{"fixed", 32000000, 2000000, "advance", "total", 0, &fixed, 9000000, false},
		{"fractional", 32000000, 0, "advance", "total", 0, &fractional, 0, true},
		{"both", 32000000, 0, "advance", "total", 30, &fixed, 0, true},
		{"zero", 32000000, 0, "advance", "total", 0, &zero, 0, true},
		{"round to zero", 100, 0, "advance", "total", 10, nil, 0, true},
		{"round to total", 100, 0, "advance", "total", 99, nil, 0, true},
		{"full preserves tiyin", 10000501, 0, "full", "", 100, nil, 10000501, false},
		{"receipt", 10000501, 0, "receipt", "", 0, nil, 0, false},
		{"largest", math.MaxInt64, 0, "advance", "total", 99, nil, 9131138316486228000, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, err := IndividualDue(c.total, c.delivery, c.timing, c.basis, c.p, c.fixed)
			if (err != nil) != c.bad || got != c.want {
				t.Fatalf("got %d %v, want %d invalid=%v", got, err, c.want, c.bad)
			}
		})
	}
}
