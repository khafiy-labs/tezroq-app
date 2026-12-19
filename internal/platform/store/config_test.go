package store

import "testing"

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
