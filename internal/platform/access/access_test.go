package access

import "testing"

func TestCan(t *testing.T) {
	const self, other = "u-self", "u-other"
	seller := Member{UserID: self, Role: "seller",
		Permissions: map[Action]Scope{OrderRead: ScopeBranch, CatalogRead: ScopeStore},
		Branches:    map[string]bool{"b1": true}}
	courier := Member{UserID: self, Role: "courier",
		Permissions: map[Action]Scope{DeliveryRead: ScopeAssigned}}
	unscoped := seller
	unscoped.Branches = nil

	for _, c := range []struct {
		name   string
		m      Member
		action Action
		target Target
		want   bool
	}{
		{"store scope ignores branch", seller, CatalogRead, Target{BranchID: "b2"}, true},
		{"own branch", seller, OrderRead, Target{BranchID: "b1"}, true},
		{"foreign branch", seller, OrderRead, Target{BranchID: "b2"}, false},
		{"branch list without target", seller, OrderRead, Target{}, true},
		{"no branch rows means no access", unscoped, OrderRead, Target{BranchID: "b2"}, false},
		{"missing permission", seller, ProductCostRead, Target{}, false},
		{"courier own delivery", courier, DeliveryRead, Target{AssigneeID: self}, true},
		{"courier foreign delivery", courier, DeliveryRead, Target{AssigneeID: other}, false},
		{"courier unassigned delivery", courier, DeliveryRead, Target{}, false},
		{"unknown scope denies", Member{Permissions: map[Action]Scope{OrderRead: "planet"}}, OrderRead, Target{}, false},
	} {
		if got := c.m.Can(c.action, c.target); got != c.want {
			t.Errorf("%s: Can = %v, want %v", c.name, got, c.want)
		}
	}
	if got := seller.BranchList(); len(got) != 1 || got[0] != "b1" {
		t.Errorf("BranchList = %v", got)
	}
	if unscoped.BranchList() == nil {
		t.Error("unscoped BranchList must be empty, not nil")
	}
}
