// Package access decides what a store member may do. The role and permission
// catalog lives in tezroq.role_permissions (migration 007); Load reads it for
// one member and Can checks an action against the member's scope.
package access

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
)

// Action is a resource.action code from tezroq.permissions.
type Action string

const (
	StoreRead           Action = "store.read"
	StoreSettingsUpdate Action = "store.settings_update"
	StoreBotManage      Action = "store.bot_manage"
	StoreSalesManage    Action = "store.sales_manage"
	BranchRead          Action = "branch.read"
	CatalogRead         Action = "catalog.read"
	CatalogWrite        Action = "catalog.write"
	MediaWrite          Action = "media.write"
	ProductCostRead     Action = "product.cost_read"
	OrderRead           Action = "order.read"
	OrderCreate         Action = "order.create"
	OrderUpdate         Action = "order.update"
	OrderRefund         Action = "order.refund"
	InventoryRead       Action = "inventory.read"
	InventoryAdjust     Action = "inventory.adjust"
	CustomerRead        Action = "customer.read"
	ChatRead            Action = "chat.read"
	ChatWrite           Action = "chat.write"
	ChatDelete          Action = "chat.delete"
	DeliveryRead        Action = "delivery.read"
	DeliveryUpdate      Action = "delivery.update"
	FinanceRead         Action = "finance.read"
	FinanceRecord       Action = "finance.record"
	FinanceSettings     Action = "finance.settings"
	ReportRead          Action = "report.read"
	ReportExport        Action = "report.export"
	PlanManage          Action = "plan.manage"
	RoleManage          Action = "role.manage"
	StaffManage         Action = "staff.manage"
	AuditRead           Action = "audit.read"
)

// Scope limits where a permission applies.
type Scope string

const (
	// ScopeStore covers the whole active store.
	ScopeStore Scope = "store"
	// ScopeBranch covers only explicitly assigned branches.
	ScopeBranch Scope = "branch"
	// ScopeAssigned covers only records assigned to the member.
	ScopeAssigned Scope = "assigned"
)

// Target is the record an action touches. Empty fields mean a store-wide
// action, such as listing, where the caller filters rows itself.
type Target struct {
	BranchID   string
	AssigneeID string
}

// Member is one user's role, permissions and branch scope in the active store.
type Member struct {
	UserID      string
	Role        string
	Permissions map[Action]Scope
	// Branches lists explicit assignments. Use BranchList for filtering.
	Branches map[string]bool
	// Support marks a platform admin with temporary owner access. Such a user
	// has no membership row, so no foreign key to memberships can name it.
	Support bool
}

// ErrNotMember means the user has no active membership in the scoped store.
var ErrNotMember = errors.New("access: not a member")

// Allows reports whether the member holds the action at all, before any
// record is known. Use it to hide fields or gate store-wide endpoints.
func (m Member) Allows(a Action) bool {
	_, ok := m.Permissions[a]
	return ok
}

// Can reports whether the member may perform a on t.
func (m Member) Can(a Action, t Target) bool {
	scope, ok := m.Permissions[a]
	if !ok {
		return false
	}
	switch scope {
	case ScopeStore:
		return true
	case ScopeBranch:
		return len(m.Branches) > 0 && (t.BranchID == "" || m.InBranch(t.BranchID))
	case ScopeAssigned:
		return t.AssigneeID != "" && t.AssigneeID == m.UserID
	}
	return false
}

// InBranch reports whether branchID is inside the member's branch scope.
func (m Member) InBranch(branchID string) bool {
	return m.allBranches() || m.Branches[branchID]
}

func (m Member) allBranches() bool {
	if m.Branches != nil {
		return false
	}
	for _, scope := range m.Permissions {
		if scope == ScopeBranch {
			return false
		}
	}
	return true
}

// BranchList returns the member's branch IDs, or nil for every branch. It
// suits a `branch_id = ANY($1) OR $1 IS NULL` filter.
func (m Member) BranchList() []string {
	if m.allBranches() {
		return nil
	}
	ids := make([]string, 0, len(m.Branches))
	for id := range m.Branches {
		ids = append(ids, id)
	}
	return ids
}

// Known reports whether role is in the catalog.
func Known(ctx context.Context, tx pgx.Tx, role string) (bool, error) {
	return dbsql.New(tx).RoleExists(ctx, role)
}

// Branched reports whether a role takes a branch scope: it holds at least one
// permission with ScopeBranch.
func Branched(ctx context.Context, tx pgx.Tx, role string) (bool, error) {
	return dbsql.New(tx).RoleHasBranchScope(ctx, role)
}

// Privileged reports whether granting the role, or changing a member or an
// invitation that has it, also needs RoleManage.
func Privileged(role string) bool { return role == "owner" || role == "admin" }

// Supports reports whether the user is a platform admin with open access to the store.
func Supports(ctx context.Context, tx pgx.Tx, organizationID, storeID, userID string) (bool, error) {
	return dbsql.New(tx).HasSupportAccess(ctx, dbsql.HasSupportAccessParams{OrganizationID: organizationID, StoreID: storeID, UserID: userID})
}

// Load reads the member from a transaction that already carries the tenant
// context of organizationID and storeID (store.Scope). The WHERE clauses
// repeat what RLS enforces.
func Load(ctx context.Context, tx pgx.Tx, organizationID, storeID, userID string) (Member, error) {
	m := Member{UserID: userID, Permissions: map[Action]Scope{}}
	q := dbsql.New(tx)
	var err error
	m.Role, err = q.GetMemberRole(ctx, dbsql.GetMemberRoleParams{OrganizationID: organizationID, StoreID: storeID, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		m.Support, err = Supports(ctx, tx, organizationID, storeID, userID)
		if err == nil && !m.Support {
			err = ErrNotMember
		}
		m.Role = "owner"
	}
	if err != nil {
		return m, err
	}
	permissions, err := q.ListRolePermissions(ctx, m.Role)
	if err != nil {
		return m, err
	}
	for _, p := range permissions {
		m.Permissions[Action(p.Permission)] = Scope(p.Scope)
	}
	branches, err := q.ListMemberBranches(ctx, dbsql.ListMemberBranchesParams{OrganizationID: organizationID, StoreID: storeID, UserID: userID})
	for _, id := range branches {
		if m.Branches == nil {
			m.Branches = map[string]bool{}
		}
		m.Branches[id] = true
	}
	return m, err
}
