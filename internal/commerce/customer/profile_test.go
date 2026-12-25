package customer

import "testing"

func TestNormalizePhone(t *testing.T) {
	for _, s := range []string{"(90) 000-00-00", "90\u00a0000 00 00", "998900000000", "00 998 90 000 00 00", "+998900000000"} {
		if n, e := NormalizePhone(s); e != nil || n != "+998900000000" {
			t.Fatal("normalization failed")
		}
	}
	if n, e := NormalizePhone("+7 (912) 345-67-89"); e != nil || n != "+79123456789" {
		t.Fatal("refused a foreign number")
	}
	for _, s := range []string{"", "+000000000", "abc", "++998900000000", "123",
		// Only zeros, a wrong length and a number that no operator has.
		"000000000", "00 000 00 00", "+998000000000", "998 00 000 00 00", "+10000000000", "+99890123456", "+9989012345678", "+998 01 234 56 78"} {
		if _, e := NormalizePhone(s); e == nil {
			t.Fatal("accepted malformed number", s)
		}
	}
}
