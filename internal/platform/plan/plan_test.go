package plan

import (
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
)

func TestFactors(t *testing.T) {
	for mask := range 64 {
		f := Factors{mask&1 != 0, mask&2 != 0, mask&4 != 0, mask&8 != 0, mask&16 != 0, mask&32 != 0}
		if f.Enabled() != (mask == 63) {
			t.Fatalf("mask %06b", mask)
		}
	}
}

// These checks fail before the first query, so they need no transaction.
func TestDenied(t *testing.T) {
	member := func(actions ...access.Action) *access.Member {
		m := access.Member{Permissions: map[access.Action]access.Scope{}}
		for _, a := range actions {
			m.Permissions[a] = access.ScopeStore
		}
		return &m
	}
	owner := member(access.CatalogWrite, access.StaffManage, access.OrderCreate, access.MediaWrite)
	for name, c := range map[string]Check{
		"unknown action":     {Action: "product.steal", Member: owner},
		"no action":          {Member: owner},
		"buyer adds product": {Action: AddProduct},
		"other permission":   {Action: AddStaff, Member: member(access.CatalogWrite)},
		"no permission":      {Action: PlaceOrder, Member: member()},
		"configuration":      {Action: AddStaff, Member: owner, Unconfigured: true},
		"service":            {Action: PlaceOrder, Unavailable: true},
	} {
		if err := Authorize(t.Context(), nil, "", "", c); !errors.Is(err, ErrDenied) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if ok, err := Includes(t.Context(), nil, "", "", "product.steal"); ok || err != nil {
		t.Error("an unknown action is included", err)
	}
}

func TestRefusalBody(t *testing.T) {
	reset := time.Date(2027, 1, 31, 19, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		refusal Refusal
		status  int
		want    string
	}{
		{Refusal{Metric: "orders", Used: 20, Limit: 20, ResetAt: &reset, AllowedAction: upgrade}, 409,
			`{"error":{"code":"LIMIT_REACHED","fields":[],"message_key":"plan.limit_reached","request_id":""},"plan":{"metric":"orders","used":20,"limit":20,"reset_at":"2027-01-31T19:00:00Z","allowed_action":"request_plan"}}`},
		{Refusal{Excluded: true, Metric: "staff", AllowedAction: upgrade}, 403,
			`{"error":{"code":"FEATURE_NOT_ENTITLED","fields":[],"message_key":"plan.feature_not_entitled","request_id":""},"plan":{"metric":"staff","used":0,"limit":0,"reset_at":null,"allowed_action":"request_plan"}}`},
	} {
		w := httptest.NewRecorder()
		c.refusal.WriteError(w)
		if got := strings.TrimSpace(w.Body.String()); w.Code != c.status || got != c.want {
			t.Errorf("got %d %s", w.Code, got)
		}
	}
}
