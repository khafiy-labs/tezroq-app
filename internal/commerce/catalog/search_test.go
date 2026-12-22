package catalog

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestProjection(t *testing.T) {
	amount := int64(12345)
	for _, tc := range []struct{ seller, cost bool }{{false, false}, {false, true}, {true, false}, {true, true}} {
		b, err := json.Marshal(project(SellerProduct{Status: "published", Price: &Money{"678", "UZS"}}, &amount, tc.seller, tc.cost))
		if err != nil {
			t.Fatal(err)
		}
		s := string(b)
		allowed := tc.seller && tc.cost
		if strings.Contains(s, "status") != tc.seller || strings.Contains(s, "cost") != allowed || strings.Contains(s, "12345") != allowed || strings.Contains(s, "678") != tc.seller {
			t.Fatal(s)
		}
	}
}
