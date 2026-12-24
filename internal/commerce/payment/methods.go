package payment

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Methods that a store can offer at checkout. Cash also means payment on
// receipt. The receipt of a transfer is recorded with the method "bank".
const (
	Cash     = "cash"
	Transfer = "transfer"
	Click    = "click"
)

var methods = []string{Cash, Transfer, Click}

// ErrMethod means that the order was not placed with the method of this request.
var ErrMethod = errors.New("payment method is not available")

// capability is what a method can do. Every method is manual except the ones of
// a payment provider.
type capability struct {
	provider           string
	onReceipt, prepaid bool
}

var capabilities = map[string]capability{
	Cash: {provider: "manual", onReceipt: true},
	// The seller confirms an order with a transfer only after the payment.
	Transfer: {provider: "manual", prepaid: true},
	Click:    {provider: "click", prepaid: true},
}

// Known reports whether a store can have the method.
func Known(method string) bool { return slices.Contains(methods, method) }

// Details is where a transfer goes. Account is complete only in the database,
// in an order snapshot and in the answer to the buyer who must pay.
type Details struct {
	Kind     string `json:"kind"`
	Holder   string `json:"holder"`
	Account  string `json:"account,omitempty"`
	Mask     string `json:"account_mask,omitempty"`
	Bank     string `json:"bank,omitempty"`
	BankCode string `json:"bank_code,omitempty"`
}

func (d Details) masked() *Details {
	if len(d.Account) >= 4 {
		d.Mask = "•••• " + d.Account[len(d.Account)-4:]
	}
	d.Account = ""
	return &d
}

// String and GoString keep the account out of logs and error texts.
func (d Details) String() string   { return d.Kind + " " + d.masked().Mask }
func (d Details) GoString() string { return d.String() }

// setting is one method of a store. Version zero is the default without a row.
type setting struct {
	Method      string     `json:"method"`
	Version     int64      `json:"version"`
	Enabled     bool       `json:"enabled"`
	Instruction string     `json:"instruction"`
	Details     *Details   `json:"details"`
	Confirmed   *time.Time `json:"confirmed_at"`
	Test        *provider  `json:"test"`
	// Issue is why the method cannot be on. Empty means that it can.
	Issue string `json:"issue"`
}

// provider holds public test identifiers. It has no field for a secret.
type provider struct {
	Merchant string `json:"merchant_id"`
	Service  string `json:"service_id"`
}

func (s setting) issue() string {
	switch {
	case s.Method == Cash:
		return ""
	case s.Method == Click:
		// ClickAdapter works only with a mock. The contract of the store and the
		// test credentials of CLICK come first.
		return "PROVIDER_UNAVAILABLE"
	case s.Details == nil:
		return "INCOMPLETE_DETAILS"
	case s.Confirmed == nil:
		return "DETAILS_NOT_CONFIRMED"
	}
	return ""
}

// settings returns every method in a fixed order, with defaults for missing rows.
func settings(ctx context.Context, tx pgx.Tx, org, shop string) ([]setting, error) {
	rows, err := tx.Query(ctx, `SELECT method,version,enabled,instruction,kind,holder,account,bank,bank_code,confirmed_at,merchant_ref,service_ref
 FROM tezroq.payment_methods WHERE organization_id=$1 AND store_id=$2`, org, shop)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	saved := map[string]setting{}
	for rows.Next() {
		var s setting
		var d Details
		var p provider
		if err = rows.Scan(&s.Method, &s.Version, &s.Enabled, &s.Instruction, &d.Kind, &d.Holder, &d.Account, &d.Bank, &d.BankCode, &s.Confirmed, &p.Merchant, &p.Service); err != nil {
			return nil, err
		}
		if d.Kind != "" {
			s.Details = &d
		}
		if p != (provider{}) {
			s.Test = &p
		}
		saved[s.Method] = s
	}
	out := make([]setting, len(methods))
	for i, method := range methods {
		s, ok := saved[method]
		if !ok {
			s = setting{Method: method, Enabled: method == Cash}
		}
		out[i] = s
	}
	return out, rows.Err()
}

// Method is a payment method of a store for the sales policy and the checkout.
type Method struct {
	Name, Provider string
	// Connection is the provider account of the store. A manual method has none.
	Connection string
	Version    int64
	// Issue is why the store cannot take this method now. Empty means that it can.
	Issue              string
	OnReceipt, Prepaid bool
	Instruction        string
	// Details has a masked account. The buyer reads all of it in the order.
	Details *Details
	full    *Details
}

// Methods returns every method in a fixed order. The transaction already has
// the tenant context of the store.
func Methods(ctx context.Context, tx pgx.Tx, org, shop string) ([]Method, error) {
	all, err := settings(ctx, tx, org, shop)
	if err != nil {
		return nil, err
	}
	out := make([]Method, len(all))
	for i, s := range all {
		can := capabilities[s.Method]
		m := Method{Name: s.Method, Provider: can.provider, Version: s.Version, Issue: s.issue(), OnReceipt: can.onReceipt, Prepaid: can.prepaid, Instruction: s.Instruction, full: s.Details}
		if m.Issue == "" && !s.Enabled {
			m.Issue = "METHOD_OFF"
		}
		if s.Details != nil {
			m.Details = s.Details.masked()
		}
		out[i] = m
	}
	return out, nil
}

// Agreement is what the buyer accepted together with the method.
type Agreement struct {
	Option    string          `json:"option_id"`
	Policy    int64           `json:"policy_version"`
	Timing    string          `json:"timing"`
	Deadlines json.RawMessage `json:"deadlines,omitempty"`
}

// Snapshot is the JSON that the order keeps.
func (m Method) Snapshot(a Agreement) ([]byte, error) {
	return json.Marshal(struct {
		terms
		Agreement
		Provider   string `json:"provider_code"`
		Connection string `json:"connection_id,omitempty"`
	}{terms{m.Version, m.Instruction, m.full}, a, m.Provider, m.Connection})
}

type terms struct {
	Version     int64    `json:"version"`
	Instruction string   `json:"instruction"`
	Details     *Details `json:"details,omitempty"`
}

var (
	separators   = strings.NewReplacer(" ", "", "-", "", "\u00a0", "")
	cardNumber   = regexp.MustCompile(`^[0-9]{16}$`)
	bankNumber   = regexp.MustCompile(`^[0-9]{20}$`)
	bankCode     = regexp.MustCompile(`^[0-9]{5}$`)
	providerID   = regexp.MustCompile(`^[0-9]{1,20}$`)
	longNumber   = regexp.MustCompile(`[0-9](?:[ \x{00a0}.-]?[0-9]){12,}`)
	secretWord   = regexp.MustCompile(`(?i)\b(?:cvv|cvc|otp)[0-9]?\b|\bpin(?:-?kod\w*)?\b|\bsms[ -]?kod|(?:^|[^\p{L}])пин(?:[ -]?код\p{L}*)?(?:[^\p{L}]|$)|(?:смс|sms)[ -]?код`)
	maxText      = 120
	maxInstruct  = 500
	errStale     = methodError{409, "STALE_CONFIG", "expected_version"}
	errNoMethod  = methodError{404, "NOT_FOUND", ""}
	errForbidden = methodError{403, "FORBIDDEN", ""}
)

type methodError struct {
	status      int
	code, field string
}

func (e methodError) Error() string { return e.code }

func invalidMethod(field string) error { return methodError{422, "INVALID_FIELD", field} }

// checkText refuses numbers of cards and accounts, which have their own field,
// and requests for codes that nobody may ask from a buyer.
func checkText(field, value string, limit int, lines bool) error {
	switch {
	case !utf8.ValidString(value) || utf8.RuneCountInString(value) > limit,
		strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && (!lines || r != '\n') }):
		return invalidMethod(field)
	case longNumber.MatchString(value):
		return methodError{422, "ACCOUNT_IN_TEXT", field}
	case secretWord.MatchString(value):
		return methodError{422, "SECRET_REQUEST", field}
	}
	return nil
}

// clean normalizes new details. An empty account keeps the saved one.
func (d Details) clean(saved *Details) (Details, error) {
	d.Holder, d.Bank, d.BankCode, d.Account, d.Mask = strings.TrimSpace(d.Holder), strings.TrimSpace(d.Bank), strings.TrimSpace(d.BankCode), separators.Replace(d.Account), ""
	if d.Account == "" && saved != nil && saved.Kind == d.Kind {
		d.Account = saved.Account
	}
	number := cardNumber
	switch d.Kind {
	case "card":
		if d.BankCode != "" {
			return d, invalidMethod("details.bank_code")
		}
	case "bank":
		number = bankNumber
		if d.Bank == "" {
			return d, invalidMethod("details.bank")
		}
		if !bankCode.MatchString(d.BankCode) {
			return d, invalidMethod("details.bank_code")
		}
	default:
		return d, invalidMethod("details.kind")
	}
	if !number.MatchString(d.Account) {
		return d, invalidMethod("details.account")
	}
	if d.Holder == "" {
		return d, invalidMethod("details.holder")
	}
	if err := checkText("details.holder", d.Holder, maxText, false); err != nil {
		return d, err
	}
	return d, checkText("details.bank", d.Bank, maxText, false)
}

// change is a PATCH. An absent field keeps its value.
type change struct {
	Expected    *int64    `json:"expected_version"`
	Enabled     *bool     `json:"enabled"`
	Instruction *string   `json:"instruction"`
	Details     *Details  `json:"details"`
	Test        *provider `json:"test"`
	Confirmed   bool      `json:"confirmed"`
}

// apply returns the changed setting, or why the store cannot have it.
func (c change) apply(s setting, now time.Time) (setting, error) {
	if c.Expected == nil {
		return s, invalidMethod("expected_version")
	}
	if *c.Expected != s.Version {
		return s, errStale
	}
	if c.Instruction != nil {
		s.Instruction = strings.TrimSpace(*c.Instruction)
		if err := checkText("instruction", s.Instruction, maxInstruct, true); err != nil {
			return s, err
		}
	}
	if c.Details != nil {
		if s.Method != Transfer {
			return s, invalidMethod("details")
		}
		d, err := c.Details.clean(s.Details)
		if err != nil {
			return s, err
		}
		// A confirmation belongs to the details that the member saw.
		if s.Details == nil || d != *s.Details {
			s.Confirmed = nil
		}
		s.Details = &d
	}
	if c.Confirmed {
		if s.Details == nil {
			return s, invalidMethod("confirmed")
		}
		s.Confirmed = &now
	}
	if p := c.Test; p != nil {
		if s.Method != Click {
			return s, invalidMethod("test")
		}
		if !providerID.MatchString(p.Merchant) {
			return s, invalidMethod("test.merchant_id")
		}
		if !providerID.MatchString(p.Service) {
			return s, invalidMethod("test.service_id")
		}
		s.Test = p
	}
	if c.Enabled != nil {
		s.Enabled = *c.Enabled
	}
	if s.Enabled {
		if issue := s.issue(); issue != "" {
			return s, methodError{422, issue, "enabled"}
		}
	}
	s.Version++
	return s, nil
}

func (rec Recorder) saveMethod(ctx context.Context, tx pgx.Tx, s setting) error {
	var d Details
	var p provider
	if s.Details != nil {
		d = *s.Details
	}
	if s.Test != nil {
		p = *s.Test
	}
	// Two edits of one version meet on the primary key or on the version.
	tag, err := tx.Exec(ctx, `INSERT INTO tezroq.payment_methods AS m
 (organization_id,store_id,method,version,enabled,instruction,kind,holder,account,bank,bank_code,confirmed_at,confirmed_by,merchant_ref,service_ref)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,CASE WHEN $12::timestamptz IS NULL THEN NULL ELSE $13::uuid END,$14,$15)
 ON CONFLICT (organization_id,store_id,method) DO UPDATE SET version=excluded.version,enabled=excluded.enabled,instruction=excluded.instruction,
 kind=excluded.kind,holder=excluded.holder,account=excluded.account,bank=excluded.bank,bank_code=excluded.bank_code,confirmed_at=excluded.confirmed_at,
 confirmed_by=CASE WHEN m.confirmed_at IS NOT DISTINCT FROM excluded.confirmed_at THEN m.confirmed_by ELSE excluded.confirmed_by END,
 merchant_ref=excluded.merchant_ref,service_ref=excluded.service_ref,updated_at=clock_timestamp()
 WHERE m.version=excluded.version-1`, rec.Organization, rec.Store, s.Method, s.Version, s.Enabled, s.Instruction, d.Kind, d.Holder, d.Account, d.Bank, d.BankCode, s.Confirmed, rec.Actor, p.Merchant, p.Service)
	if err == nil && tag.RowsAffected() != 1 {
		return errStale
	}
	return err
}

// public hides the account from every member, also from the one who typed it.
func (s setting) public() setting {
	if s.Details != nil {
		s.Details = s.Details.masked()
	}
	s.Issue = s.issue()
	return s
}

func registerMethods(router chi.Router, h store.Handler, limited func(http.HandlerFunc) http.HandlerFunc) {
	const list = "/api/v1/stores/{store_id}/payment-methods"
	handle := func(w http.ResponseWriter, r *http.Request) {
		write := r.Method == http.MethodPatch
		h.SellerStatus(w, r, write, http.StatusOK, func(tx pgx.Tx, user string, seller *login.Seller) (any, error) {
			if seller.StoreID != chi.URLParam(r, "store_id") {
				return nil, failure(r, pgx.ErrNoRows)
			}
			out, err := Recorder{seller.OrganizationID, seller.StoreID, user}.methods(w, r, tx, write)
			var known methodError
			if errors.As(err, &known) {
				p := problem(r, known.status, known.code)
				if known.field != "" {
					p.Fields = []any{map[string]string{"path": known.field}}
				}
				return nil, p
			}
			return out, failure(r, err)
		})
	}
	router.Get(list, limited(handle))
	router.Patch(list+"/{method}", limited(handle))
}

func (rec Recorder) methods(w http.ResponseWriter, r *http.Request, tx pgx.Tx, write bool) (any, error) {
	ctx := r.Context()
	if err := store.Scope(ctx, tx, rec.Actor, rec.Organization, rec.Store); err != nil {
		return nil, err
	}
	m, err := access.Load(ctx, tx, rec.Organization, rec.Store, rec.Actor)
	if err != nil {
		return nil, err
	}
	action := access.FinanceRead
	if write {
		action = access.FinanceSettings
	}
	if m.Permissions[action] != access.ScopeStore {
		return nil, errForbidden
	}
	all, err := settings(ctx, tx, rec.Organization, rec.Store)
	if err != nil {
		return nil, err
	}
	if !write {
		for i, s := range all {
			all[i] = s.public()
		}
		return map[string]any{"methods": all}, nil
	}
	for _, s := range all {
		if s.Method != chi.URLParam(r, "method") {
			continue
		}
		var c change
		if !decode(w, r, &c) {
			return nil, ErrInvalid
		}
		// PostgreSQL keeps microseconds, and saveMethod compares the time.
		if s, err = c.apply(s, time.Now().UTC().Truncate(time.Microsecond)); err != nil {
			return nil, err
		}
		if err = rec.saveMethod(ctx, tx, s); err != nil {
			return nil, err
		}
		return s.public(), nil
	}
	return nil, errNoMethod
}
