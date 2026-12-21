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
