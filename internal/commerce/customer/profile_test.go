package customer

import "testing"

func TestNormalizePhone(t *testing.T) {
	for _, s := range []string{"(90) 000-00-00", "998900000000", "00 998 90 000 00 00", "+998900000000"} {
		if n, e := NormalizePhone(s); e != nil || n != "+998900000000" {
			t.Fatal("normalization failed")
		}
	}
	for _, s := range []string{"", "+000000000", "abc", "++998900000000", "123"} {
		if _, e := NormalizePhone(s); e == nil {
			t.Fatal("accepted malformed number")
		}
	}
}
