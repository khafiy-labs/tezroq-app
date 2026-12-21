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
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Staff rules:
//   - staff.manage invites, revokes, blocks, removes and changes the role or
//     branches of seller, warehouse, finance and courier members;
//   - role.manage is needed as well to grant owner or admin and to touch a
//     member or invitation that has one of those roles;
//   - the store always keeps one active owner (trigger keep_store_owner).

// Member is one membership of the active store.
type Member struct {
	UserID    string   `json:"user_id"`
	Email     string   `json:"email"`
	Role      string   `json:"role"`
	BranchIDs []string `json:"branch_ids"`
	Blocked   bool     `json:"blocked"`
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
	EmailSent *bool `json:"email_sent,omitempty" db:"-"`
}

var (
	errMemberNotFound     = &apiError{status: 404, code: "MEMBER_NOT_FOUND"}
	errInvitationNotFound = &apiError{status: 404, code: "INVITATION_NOT_FOUND"}
	errLastOwner          = &apiError{status: 409, code: "LAST_OWNER"}
	errAlreadyMember      = &apiError{status: 409, code: "ALREADY_MEMBER"}
	errInvitationLimit    = &apiError{status: 429, code: "INVITATION_LIMIT"}
	errInvitationPending  = &apiError{status: 409, code: "INVITATION_PENDING", field: "email"}
)

const dailyInvitations = 50

func invalid(field string) error { return &apiError{status: 422, code: "INVALID_STAFF", field: field} }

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
	var n int
	err = tx.QueryRow(ctx, `SELECT count(*) FROM tezroq.branches
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND id = ANY($3::uuid[])`, s.OrganizationID, s.StoreID, ids).Scan(&n)
	if err == nil && n != len(ids) {
		err = invalid("branch_ids")
	}
	return err
}

func dedupe(ids []string) []string {
	out := slices.Clone(ids)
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
		rows, err := tx.Query(ctx, `SELECT m.user_id::text, u.email, m.role,
 array(SELECT branch_id::text FROM tezroq.member_scopes x WHERE (x.organization_id, x.store_id, x.user_id) =
  (m.organization_id, m.store_id, m.user_id) ORDER BY branch_id), m.blocked_at IS NOT NULL
 FROM tezroq.memberships m JOIN tezroq.users u ON u.id = m.user_id
 WHERE m.organization_id = $1::uuid AND m.store_id = $2::uuid ORDER BY u.email LIMIT 500`, s.OrganizationID, s.StoreID)
		if err != nil {
			return nil, err
		}
		members, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Member])
		if err != nil {
			return nil, err
		}
		rows, err = tx.Query(ctx, `SELECT id::text, email, role, branch_ids::text[], expires_at, ''
 FROM tezroq.invitations WHERE organization_id = $1::uuid AND store_id = $2::uuid
 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at LIMIT 500`, s.OrganizationID, s.StoreID)
		if err != nil {
			return nil, err
		}
		invitations, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Invitation])
		if invitations == nil {
			invitations = []Invitation{}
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
		var member bool
		err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM tezroq.memberships m JOIN tezroq.users u ON u.id = m.user_id
 WHERE m.organization_id = $1::uuid AND m.store_id = $2::uuid AND lower(u.email) = lower($3))`,
			s.OrganizationID, s.StoreID, input.Email).Scan(&member)
		if err != nil {
			return nil, err
		}
		if member {
			return nil, errAlreadyMember
		}
		// An expired invitation no longer blocks a new one.
		if _, err := tx.Exec(ctx, `UPDATE tezroq.invitations SET revoked_at = now()
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND lower(email) = lower($3)
 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= now()`, s.OrganizationID, s.StoreID, input.Email); err != nil {
			return nil, err
		}
		// Every invitation sends an email to an arbitrary address.
		var recent int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM tezroq.invitations
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND created_at > now() - interval '1 day'`, s.OrganizationID, s.StoreID).Scan(&recent); err != nil {
			return nil, err
		}
		if recent >= dailyInvitations {
			return nil, errInvitationLimit
		}
		raw := make([]byte, 32)
		rand.Read(raw)
		token := base64.RawURLEncoding.EncodeToString(raw)
		sum := sha256.Sum256([]byte(token))
		inv := Invitation{Email: input.Email, Role: input.Role, BranchIDs: input.BranchIDs, Token: token}
		err = tx.QueryRow(ctx, `INSERT INTO tezroq.invitations
 (organization_id, store_id, email, role, branch_ids, token_digest, invited_by)
 VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7) RETURNING id::text, expires_at`,
			s.OrganizationID, s.StoreID, input.Email, input.Role, input.BranchIDs, sum[:], userID).Scan(&inv.ID, &inv.ExpiresAt)
		return inv, storeError(err)
	})
	if err != nil {
		fail(w, err)
		return
	}
	inv := out.(Invitation)
	sent := h.Invite != nil && h.Invite(inv.Email, inv.Token) == nil
	inv.EmailSent = &sent
	reply(w, http.StatusOK, inv)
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
		var role string
		err = tx.QueryRow(ctx, `SELECT role FROM tezroq.invitations
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
 AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE`, s.OrganizationID, s.StoreID, id).Scan(&role)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errInvitationNotFound
		}
		if err != nil {
			return nil, err
		}
		if err := guard(m, role); err != nil {
			return nil, err
		}
		_, err = tx.Exec(ctx, `UPDATE tezroq.invitations SET revoked_at = now()
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid`, s.OrganizationID, s.StoreID, id)
		return map[string]string{"id": id, "status": "revoked"}, err
	})
}

// target locks the member for a change and checks role.manage for it.
func target(ctx context.Context, tx pgx.Tx, s *login.Seller, m access.Member, id string) (Member, error) {
	var x Member
	if !uuidPattern.MatchString(id) {
		return x, errMemberNotFound
	}
	err := tx.QueryRow(ctx, `SELECT m.user_id::text, u.email, m.role, m.blocked_at IS NOT NULL
 FROM tezroq.memberships m JOIN tezroq.users u ON u.id = m.user_id
 WHERE m.organization_id = $1::uuid AND m.store_id = $2::uuid AND m.user_id = $3::uuid
 FOR NO KEY UPDATE OF m`, s.OrganizationID, s.StoreID, id).Scan(&x.UserID, &x.Email, &x.Role, &x.Blocked)
	if errors.Is(err, pgx.ErrNoRows) {
		return x, errMemberNotFound
	}
	if err != nil {
		return x, err
	}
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
		blockedAt := "keep"
		if input.Blocked != nil {
			blockedAt = map[bool]string{true: "true", false: "false"}[*input.Blocked]
		}
		_, err = tx.Exec(ctx, `UPDATE tezroq.memberships SET role = $4,
 blocked_at = CASE $5::text WHEN 'true' THEN coalesce(blocked_at, now()) WHEN 'false' THEN NULL ELSE blocked_at END
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND user_id = $3::uuid`,
			s.OrganizationID, s.StoreID, x.UserID, role, blockedAt)
		if err != nil {
			return nil, storeError(err)
		}
		// A new branch list replaces the old one; a role without branch scope
		// keeps none.
		if input.BranchIDs != nil || !branched {
			if _, err := tx.Exec(ctx, `DELETE FROM tezroq.member_scopes
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND user_id = $3::uuid`, s.OrganizationID, s.StoreID, x.UserID); err != nil {
				return nil, err
			}
		}
		if len(branches) > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO tezroq.member_scopes (organization_id, store_id, user_id, branch_id)
 SELECT $1, $2, $3, unnest($4::uuid[])`, s.OrganizationID, s.StoreID, x.UserID, branches); err != nil {
				return nil, storeError(err)
			}
		}
		err = tx.QueryRow(ctx, `SELECT m.role, array(SELECT branch_id::text FROM tezroq.member_scopes x
 WHERE (x.organization_id, x.store_id, x.user_id) = (m.organization_id, m.store_id, m.user_id) ORDER BY branch_id),
 m.blocked_at IS NOT NULL FROM tezroq.memberships m
 WHERE m.organization_id = $1::uuid AND m.store_id = $2::uuid AND m.user_id = $3::uuid`,
			s.OrganizationID, s.StoreID, x.UserID).Scan(&x.Role, &x.BranchIDs, &x.Blocked)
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
		_, err = tx.Exec(ctx, `DELETE FROM tezroq.memberships
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND user_id = $3::uuid`, s.OrganizationID, s.StoreID, x.UserID)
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
	h.seller(w, r, true, func(tx pgx.Tx, _ string, s *login.Seller) (any, error) {
		ctx := r.Context()
		var org, store, id string
		err := tx.QueryRow(ctx, "SELECT * FROM tezroq.find_invitation($1,$2)", sum[:], s.Email).Scan(&org, &store, &id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errInvitationNotFound
		}
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `SELECT set_config('app.user_id', '', true),
 set_config('app.organization_id', $1, true), set_config('app.store_id', $2, true)`, org, store); err != nil {
			return nil, err
		}
		var userID string
		err = tx.QueryRow(ctx, `WITH ins AS (INSERT INTO tezroq.users (email) VALUES ($1) ON CONFLICT (email) DO NOTHING RETURNING id)
 SELECT id::text FROM ins UNION ALL SELECT id::text FROM tezroq.users WHERE email = $1 LIMIT 1`, s.Email).Scan(&userID)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, "SELECT set_config('app.actor_id',$1,true)", userID); err != nil {
			return nil, err
		}
		var role string
		var branches []string
		err = tx.QueryRow(ctx, `UPDATE tezroq.invitations SET accepted_at = now()
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
 RETURNING role, branch_ids::text[]`, org, store, id).Scan(&role, &branches)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errInvitationNotFound
		}
		if err != nil {
			return nil, err
		}
		if err := checkBranches(ctx, tx, &login.Seller{OrganizationID: org, StoreID: store}, role, branches); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO tezroq.memberships (organization_id, store_id, user_id, role)
 VALUES ($1, $2, $3, $4)`, org, store, userID, role); err != nil {
			return nil, storeError(err)
		}
		if len(branches) > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO tezroq.member_scopes (organization_id, store_id, user_id, branch_id)
 SELECT $1, $2, $3, unnest($4::uuid[])`, org, store, userID, branches); err != nil {
				return nil, storeError(err)
			}
		}
		s.OrganizationID, s.StoreID = org, store
		settings, err := read(ctx, tx, org, store)
		return map[string]any{"store": settings, "role": role}, err
	})
}
