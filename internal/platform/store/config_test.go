package store

import (
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"testing"
)

func TestConfigInheritance(t *testing.T) {
	yes, no := true, false
	l := layers{Template: layer{Made: &yes}, Category: layer{Made: &no}}
	got, err := l.resolve()
	if err != nil || *got.Made || *got.TTL != 900 {
		t.Fatal(got, err)
	}
	l.Store.Stock = &no
	l.Product.Stock = &yes
	if _, err = l.resolve(); err == nil {
		t.Fatal("store prohibition bypassed")
	}
}

func TestCapabilities(t *testing.T) {
	for mask := 0; mask < 16; mask++ {
		name := inviteAction
		if mask&1 == 0 {
			name = "future.action"
		}
		m := access.Member{}
		if mask&2 != 0 {
			m.Permissions = map[access.Action]access.Scope{access.StaffManage: access.ScopeStore}
		}
		enabled := mask&4 != 0
		if capabilities(m, mask&8 != 0, layer{Invite: &enabled})[name] != (mask == 15) {
			t.Fatalf("mask %04b", mask)
		}
	}
}

func TestStorefront(t *testing.T) {
	v := &storefront{Color: "#cc0022", Logo: "https://cdn.example/logo.png", Product: "https://t.me/demo_bot/shop?startapp=shirt"}
	l := layers{Storefront: v}
	if _, err := l.resolve(); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*storefront){
		func(s *storefront) { s.Color = "red" },
		func(s *storefront) { s.Logo = "javascript:x" },
		func(s *storefront) { s.Product = "https://t.me.example/shop?startapp=x" },
	} {
		bad := *v
		change(&bad)
		if _, err := (layers{Storefront: &bad}).resolve(); err == nil {
			t.Fatal(bad)
		}
	}
}
