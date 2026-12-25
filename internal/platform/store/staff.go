package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/mail"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Staff rules:
//   - staff.manage invites, revokes, blocks, removes and changes the role or
//     branches of seller, warehouse, finance and courier members;
//   - role.manage is needed as well to grant owner or admin and to touch a
//     member or invitation that has one of those roles;
//   - a new owner must be below the store limit of the own account;
//   - the store always keeps one active owner (trigger keep_store_owner).

// Member is one membership of the active store.
type Member struct {
	UserID    string   `json:"user_id"`
	Email     string   `json:"email"`
	Role      string   `json:"role"`
	BranchIDs []string `json:"branch_ids"`
	Blocked   bool     `json:"blocked"`
	// Name identifies a member that logs in with Telegram and has no email.
	Name string `json:"name"`
}

// Invitation is an open staff invitation. Token is only set in the reply that
// creates it.
type Invitation struct {
	ID        string    `json:"id"`
	Email     string    `json:"email"`
	Role      string    `json:"role"`
	BranchIDs []string  `json:"branch_ids"`
	ExpiresAt time.Time `json:"expires_at"`
	Token     string    `json:"token,omitempty"`
	// EmailSent is only set in the reply that creates the invitation.
	EmailSent *bool `json:"email_sent,omitempty"`
}

var (
	errMemberNotFound     = &api.Error{Status: 404, Code: "MEMBER_NOT_FOUND"}
	errInvitationNotFound = &api.Error{Status: 404, Code: "INVITATION_NOT_FOUND"}
	errLastOwner          = &api.Error{Status: 409, Code: "LAST_OWNER"}
	errAlreadyMember      = &api.Error{Status: 409, Code: "ALREADY_MEMBER"}
	errStaffLimit         = &api.Error{Status: 409, Code: "STAFF_LIMIT"}
	errInvitationLimit    = &api.Error{Status: 429, Code: "INVITATION_LIMIT"}
	errInvitationPending  = &api.Error{Status: 409, Code: "INVITATION_PENDING", Field: "email"}
)

const dailyInvitations = 50

func invalid(field string) error { return &api.Error{Status: 422, Code: "INVALID_STAFF", Field: field} }

func (h Handler) registerStaff(r chi.Router) {
	r.Get("/api/v1/staff", h.staff)
	r.Post("/api/v1/staff/invitations", h.invite)
	r.Delete("/api/v1/staff/invitations/{invitation_id}", h.revoke)
	r.Patch("/api/v1/staff/{user_id}", h.updateMember)
	r.Delete("/api/v1/staff/{user_id}", h.removeMember)
	r.Post("/api/v1/invitations/accept", h.accept)
}

// checkRole rejects a role outside the catalog.
func checkRole(ctx context.Context, tx pgx.Tx, role string) error {
	ok, err := access.Known(ctx, tx, role)
	if err == nil && !ok {
		err = invalid("role")
	}
	return err
}

// guard checks role.manage when a privileged role is involved.
func guard(m access.Member, roles ...string) error {
	for _, role := range roles {
		if access.Privileged(role) && !m.Allows(access.RoleManage) {
			return errForbidden
		}
	}
	return nil
}

// storeError maps database errors of staff changes to API errors.
func storeError(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch {
		case pg.Code == "23514" && pg.ConstraintName == "last_owner":
			return errLastOwner
		case pg.Code == "23505" && pg.ConstraintName == "invitations_open":
			return errInvitationPending
		case pg.Code == "23505" && pg.ConstraintName == "memberships_pkey":
			return errAlreadyMember
		case pg.Code == "23503" && strings.Contains(pg.ConstraintName, "role"):
			return invalid("role")
		case pg.Code == "23503" && strings.Contains(pg.ConstraintName, "branch"):
			return invalid("branch_ids")
		}
	}
	return err
}

// checkBranches validates the branch scope for role in the active store.
func checkBranches(ctx context.Context, tx pgx.Tx, s *login.Seller, role string, ids []string) error {
	branched, err := access.Branched(ctx, tx, role)
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		if branched {
			return invalid("branch_ids")
		}
		return nil
	}
	if len(ids) > 50 {
		return invalid("branch_ids")
	}
	for _, id := range ids {
		if !uuidPattern.MatchString(id) {
			return invalid("branch_ids")
		}
	}
	if !branched {
		return invalid("branch_ids")
	}
	n, err := dbsql.New(tx).CountBranches(ctx, dbsql.CountBranchesParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, IDs: ids})
	if err == nil && int(n) != len(ids) {
		err = invalid("branch_ids")
	}
	return err
}

func dedupe(ids []string) []string {
	out := append([]string{}, ids...)
	slices.Sort(out)
	return slices.Compact(out)
}

func validEmail(s string) bool {
	a, err := mail.ParseAddress(s)
	return err == nil && a.Address == s && !strings.ContainsAny(s, "\r\n<>") && len(s) <= 254
}

func (h Handler) staff(w http.ResponseWriter, r *http.Request) {
	h.seller(w, r, false, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		if _, err := active(ctx, tx, userID, s, access.StaffManage); err != nil {
			return nil, err
		}
		q := dbsql.New(tx)
		rows, err := q.ListMembers(ctx, dbsql.ListMembersParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
		if err != nil {
			return nil, err
		}
		members := make([]Member, len(rows))
		for i, x := range rows {
			members[i] = Member(x)
		}
		open, err := q.ListInvitations(ctx, dbsql.ListInvitationsParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
		invitations := make([]Invitation, len(open))
		for i, x := range open {
			invitations[i] = Invitation{ID: x.ID, Email: x.Email, Role: x.Role, BranchIDs: x.BranchIDs, ExpiresAt: x.ExpiresAt}
		}
		return map[string]any{"members": members, "invitations": invitations}, err
	})
}

func (h Handler) invite(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Email     string   `json:"email"`
		Role      string   `json:"role"`
		BranchIDs []string `json:"branch_ids"`
	}
	if err := decode(w, r, &input); err != nil {
		fail(w, err)
		return
	}
	if !validEmail(input.Email) {
		fail(w, invalid("email"))
		return
	}
	input.BranchIDs = dedupe(input.BranchIDs)
	out, err := h.sellerTx(r, true, false, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		m, err := active(ctx, tx, userID, s, access.StaffManage)
		if err != nil {
			return nil, err
		}
		_, data, entitled, err := snapshot(ctx, tx, s)
		if err != nil {
			return nil, err
		}
		effective, err := data.resolve()
		if err != nil {
			return nil, err
		}
		if !capabilities(m, entitled, effective)[inviteAction] {
			return nil, errForbidden
		}
		if err := checkRole(ctx, tx, input.Role); err != nil {
			return nil, err
		}
		if err := guard(m, input.Role); err != nil {
			return nil, err
		}
		if err := checkBranches(ctx, tx, s, input.Role, input.BranchIDs); err != nil {
			return nil, err
		}
		q := dbsql.New(tx)
		member, err := q.IsMemberEmail(ctx, dbsql.IsMemberEmailParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, Email: input.Email})
		if err != nil {
			return nil, err
		}
		if member {
			return nil, errAlreadyMember
		}
		if err := q.RevokeExpiredInvitations(ctx, dbsql.RevokeExpiredInvitationsParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, Email: input.Email}); err != nil {
			return nil, err
		}
		// Every invitation sends an email to an arbitrary address.
		recent, err := q.CountRecentInvitations(ctx, dbsql.CountRecentInvitationsParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
		if err != nil {
			return nil, err
		}
		if recent >= dailyInvitations {
			return nil, errInvitationLimit
		}
		if err := plan.Authorize(ctx, tx, s.OrganizationID, s.StoreID, plan.Check{Action: plan.AddStaff, Member: &m}); err != nil {
			return nil, err
		}
		raw := make([]byte, 32)
		rand.Read(raw)
		token := base64.RawURLEncoding.EncodeToString(raw)
		sum := sha256.Sum256([]byte(token))
		inv := Invitation{Email: input.Email, Role: input.Role, BranchIDs: input.BranchIDs, Token: token}
		row, err := q.CreateInvitation(ctx, dbsql.CreateInvitationParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, Email: input.Email, Role: input.Role,
			BranchIDs: input.BranchIDs, TokenDigest: sum[:], InvitedBy: userID})
		inv.ID, inv.ExpiresAt = row.ID, row.ExpiresAt
		return inv, storeError(err)
	})
	if err != nil {
		fail(w, err)
		return
	}
	inv := out.(Invitation)
	sent := h.Invite != nil && h.Invite(inv.Email, inv.Token) == nil
	inv.EmailSent = &sent
	api.JSON(w, http.StatusOK, inv)
}

func (h Handler) revoke(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "invitation_id")
	h.seller(w, r, true, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		m, err := active(ctx, tx, userID, s, access.StaffManage)
		if err != nil {
			return nil, err
		}
		if !uuidPattern.MatchString(id) {
			return nil, errInvitationNotFound
		}
		q := dbsql.New(tx)
		role, err := q.LockInvitationRole(ctx, dbsql.LockInvitationRoleParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errInvitationNotFound
		}
		if err != nil {
			return nil, err
		}
		if err := guard(m, role); err != nil {
			return nil, err
		}
		err = q.RevokeInvitation(ctx, dbsql.RevokeInvitationParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, ID: id})
		return map[string]string{"id": id, "status": "revoked"}, err
	})
}

// target locks the member for a change and checks role.manage for it.
func target(ctx context.Context, tx pgx.Tx, s *login.Seller, m access.Member, id string) (Member, error) {
	var x Member
	if !uuidPattern.MatchString(id) {
		return x, errMemberNotFound
	}
	row, err := dbsql.New(tx).LockMember(ctx, dbsql.LockMemberParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, UserID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return x, errMemberNotFound
	}
	if err != nil {
		return x, err
	}
	x = Member{UserID: row.UserID, Email: row.Email, Role: row.Role, Blocked: row.Blocked}
	return x, guard(m, x.Role)
}

func (h Handler) updateMember(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "user_id")
	var input struct {
		Role      *string   `json:"role"`
		BranchIDs *[]string `json:"branch_ids"`
		Blocked   *bool     `json:"blocked"`
	}
	if err := decode(w, r, &input); err != nil {
		fail(w, err)
		return
	}
	h.seller(w, r, true, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		m, err := active(ctx, tx, userID, s, access.StaffManage)
		if err != nil {
			return nil, err
		}
		x, err := target(ctx, tx, s, m, id)
		if err != nil {
			return nil, err
		}
		if input.Blocked != nil && *input.Blocked && x.UserID == userID {
			return nil, invalid("blocked")
		}
		role := x.Role
		if input.Role != nil {
			if err := checkRole(ctx, tx, *input.Role); err != nil {
				return nil, err
			}
			if err := guard(m, *input.Role); err != nil {
				return nil, err
			}
			role = *input.Role
		}
		branched, err := access.Branched(ctx, tx, role)
		if err != nil {
			return nil, err
		}
		if branched && role != x.Role && input.BranchIDs == nil {
			return nil, invalid("branch_ids")
		}
		var branches []string
		if input.BranchIDs != nil {
			branches = dedupe(*input.BranchIDs)
			if err := checkBranches(ctx, tx, s, role, branches); err != nil {
				return nil, err
			}
		}
		if role == "owner" && x.Role != "owner" {
			if err := organization.CheckLimit(ctx, tx, x.UserID, s.StoreID); err != nil {
				return nil, err
			}
		}
		if x.Blocked && input.Blocked != nil && !*input.Blocked {
			if err := plan.Authorize(ctx, tx, s.OrganizationID, s.StoreID, plan.Check{Action: plan.AddStaff, Member: &m}); err != nil {
				return nil, err
			}
		}
		q := dbsql.New(tx)
		err = q.UpdateMember(ctx, dbsql.UpdateMemberParams{Role: role, Blocked: input.Blocked, OrganizationID: s.OrganizationID, StoreID: s.StoreID, UserID: x.UserID})
		if err != nil {
			return nil, storeError(err)
		}
		// A new branch list replaces the old one; a role without branch scope
		// keeps none.
		if input.BranchIDs != nil || !branched {
			if err := q.ClearMemberBranches(ctx, dbsql.ClearMemberBranchesParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, UserID: x.UserID}); err != nil {
				return nil, err
			}
		}
		if len(branches) > 0 {
			if err := q.AddMemberBranches(ctx, dbsql.AddMemberBranchesParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, UserID: x.UserID, Branches: branches}); err != nil {
				return nil, storeError(err)
			}
		}
		state, err := q.GetMemberState(ctx, dbsql.GetMemberStateParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, UserID: x.UserID})
		x.Role, x.BranchIDs, x.Blocked = state.Role, state.BranchIDs, state.Blocked
		return x, err
	})
}

func (h Handler) removeMember(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "user_id")
	h.seller(w, r, true, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		m, err := active(ctx, tx, userID, s, access.StaffManage)
		if err != nil {
			return nil, err
		}
		x, err := target(ctx, tx, s, m, id)
		if err != nil {
			return nil, err
		}
		err = dbsql.New(tx).RemoveMember(ctx, dbsql.RemoveMemberParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, UserID: x.UserID})
		if err != nil {
			return nil, storeError(err)
		}
		return map[string]string{"user_id": x.UserID, "status": "removed"}, nil
	})
}

// accept turns a one-time invitation into a membership of the session's
// email and makes the store active. Unknown, used, revoked and expired
// tokens and tokens for another email all answer INVITATION_NOT_FOUND.
func (h Handler) accept(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Token string `json:"token"`
	}
	if err := decode(w, r, &input); err != nil {
		fail(w, err)
		return
	}
	if len(input.Token) != 43 {
		fail(w, errInvitationNotFound)
		return
	}
	sum := sha256.Sum256([]byte(input.Token))
	h.AnyStore().seller(w, r, true, func(tx pgx.Tx, _ string, s *login.Seller) (any, error) {
		ctx := r.Context()
		q := dbsql.New(tx)
		found, err := q.FindInvitation(ctx, dbsql.FindInvitationParams{TokenDigest: sum[:], Email: s.Email})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errInvitationNotFound
		}
		if err != nil {
			return nil, err
		}
		org, store := found.OrganizationID, found.StoreID
		if err := tenant.Scope(ctx, tx, org, store); err != nil {
			return nil, err
		}
		userID, err := login.EnsureUser(ctx, tx, *s)
		if err != nil {
			return nil, err
		}
		if err := tenant.Actor(ctx, tx, userID); err != nil {
			return nil, err
		}
		accepted, err := q.AcceptInvitation(ctx, dbsql.AcceptInvitationParams{OrganizationID: org, StoreID: store, ID: found.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errInvitationNotFound
		}
		if err != nil {
			return nil, err
		}
		role, branches := accepted.Role, accepted.BranchIDs
		if err := checkBranches(ctx, tx, &login.Seller{OrganizationID: org, StoreID: store}, role, branches); err != nil {
			return nil, err
		}
		if role == "owner" {
			if err := organization.CheckLimit(ctx, tx, userID, store); err != nil {
				return nil, err
			}
		}
		// The invitation no longer counts, so a plan with fewer places can refuse it.
		// The invited person gets no detail of the plan.
		err = plan.Authorize(ctx, tx, org, store, plan.Check{Action: plan.AddStaff, Invited: true})
		var full *plan.Refusal
		if errors.As(err, &full) {
			return nil, errStaffLimit
		}
		if err != nil {
			return nil, err
		}
		if err := q.CreateMembership(ctx, dbsql.CreateMembershipParams{OrganizationID: org, StoreID: store, UserID: userID, Role: role}); err != nil {
			return nil, storeError(err)
		}
		if len(branches) > 0 {
			if err := q.AddMemberBranches(ctx, dbsql.AddMemberBranchesParams{OrganizationID: org, StoreID: store, UserID: userID, Branches: branches}); err != nil {
				return nil, storeError(err)
			}
		}
		s.OrganizationID, s.StoreID = org, store
		settings, err := read(ctx, tx, org, store)
		return map[string]any{"store": settings, "role": role}, err
	})
}
