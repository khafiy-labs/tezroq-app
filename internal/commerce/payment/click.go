package payment

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Secret is a key that no log, error text or JSON can show.
type Secret string

func (Secret) Format(s fmt.State, _ rune)   { _, _ = io.WriteString(s, "[redacted]") }
func (Secret) MarshalJSON() ([]byte, error) { return []byte(`"[redacted]"`), nil }

// Gateway is the remote API of a provider: the state of a transaction and its
// refund. Tests use a mock. There is no live implementation yet.
type Gateway interface {
	Status(ctx context.Context, transaction string) (Report, error)
	Refund(ctx context.Context, transaction string) error
}

// ClickAdapter speaks the CLICK Shop API: a signed Prepare, then a signed
// Complete. transaction_param and merchant_trans_id are the attempt ID.
type ClickAdapter struct {
	Merchant, Service string
	Key               Secret
	// Pay is the address of the payment page.
	Pay    string
	Remote Gateway
}

var (
	soums    = regexp.MustCompile(`^([0-9]{1,13})(?:\.([0-9]{1,2})0*)?$`)
	clickID  = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
	branchID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

// tiyin converts an amount of CLICK in soums without a rounding step.
func tiyin(v string) (int64, bool) {
	m := soums.FindStringSubmatch(v)
	if m == nil {
		return 0, false
	}
	n, err := strconv.ParseInt(m[1]+(m[2] + "00")[:2], 10, 64)
	return n, err == nil && n > 0
}

func (ClickAdapter) Method() string { return Click }

func (c ClickAdapter) Start(a Attempt, back string) (string, error) {
	u, err := url.Parse(c.Pay)
	if err != nil || u.Host == "" {
		return "", ErrUnavailable
	}
	if a.Status != "open" || a.Currency != "UZS" || a.Minor <= 0 {
		return "", ErrAttempt
	}
	q := url.Values{
		"service_id": {c.Service}, "merchant_id": {c.Merchant}, "transaction_param": {a.ID},
		"amount": {fmt.Sprintf("%d.%02d", a.Minor/100, a.Minor%100)},
	}
	if back != "" {
		q.Set("return_url", back)
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// sign is the md5 that the Shop API defines. merchant_prepare_id is empty in
// Prepare.
func (c ClickAdapter) sign(form url.Values) string {
	sum := md5.Sum([]byte(form.Get("click_trans_id") + form.Get("service_id") + string(c.Key) + form.Get("merchant_trans_id") +
		form.Get("merchant_prepare_id") + form.Get("amount") + form.Get("action") + form.Get("sign_time")))
	return hex.EncodeToString(sum[:])
}

func (c ClickAdapter) Verify(body []byte) (Notice, Refusal) {
	var n Notice
	form, err := url.ParseQuery(string(body))
	if err != nil {
		return n, RefusedRequest
	}
	for _, values := range form {
		// The signature must cover the value that is used.
		if len(values) != 1 {
			return n, RefusedRequest
		}
	}
	for _, name := range []string{"click_trans_id", "service_id", "merchant_trans_id", "amount", "action", "error", "sign_time", "sign_string"} {
		if form.Get(name) == "" {
			return n, RefusedRequest
		}
	}
	action := form.Get("action")
	if (action == "1") != (form.Get("merchant_prepare_id") != "") && (action == "0" || action == "1") {
		return n, RefusedRequest
	}
	if c.Key == "" || subtle.ConstantTimeCompare([]byte(c.sign(form)), []byte(form.Get("sign_string"))) != 1 {
		return n, RefusedSignature
	}
	// From here the request is authentic, so its IDs can go into the answer.
	n = Notice{Complete: action == "1", Transaction: form.Get("click_trans_id"), Attempt: form.Get("merchant_trans_id"), Currency: "UZS"}
	if action != "0" && action != "1" {
		return n, RefusedAction
	}
	if form.Get("service_id") != c.Service || !clickID.MatchString(n.Transaction) {
		return n, RefusedRequest
	}
	code, err := strconv.Atoi(form.Get("error"))
	if err != nil {
		return n, RefusedRequest
	}
	n.Failed = code != 0
	if n.Complete {
		if n.Prepared, err = strconv.ParseInt(form.Get("merchant_prepare_id"), 10, 64); err != nil {
			return n, RefusedTransaction
		}
	}
	var ok bool
	if n.Minor, ok = tiyin(form.Get("amount")); !ok {
		return n, RefusedAmount
	}
	return n, ""
}

type clickAnswer struct {
	Transaction int64  `json:"click_trans_id"`
	Attempt     string `json:"merchant_trans_id"`
	Prepare     *int64 `json:"merchant_prepare_id,omitempty"`
	Confirm     *int64 `json:"merchant_confirm_id,omitempty"`
	Error       int    `json:"error"`
	Note        string `json:"error_note"`
}

func (ClickAdapter) Answer(n Notice, out Outcome) any {
	a := clickAnswer{Attempt: n.Attempt}
	a.Transaction, _ = strconv.ParseInt(n.Transaction, 10, 64)
	if out.ID != 0 {
		if n.Complete {
			a.Confirm = &out.ID
		} else {
			a.Prepare = &out.ID
		}
	}
	switch out.Refusal {
	case "":
		a.Note = "Success"
	case RefusedSignature:
		a.Error, a.Note = -1, "SIGN CHECK FAILED!"
	case RefusedAmount:
		a.Error, a.Note = -2, "Incorrect parameter amount"
	case RefusedAction:
		a.Error, a.Note = -3, "Action not found"
	case RefusedPaid:
		a.Error, a.Note = -4, "Already paid"
	case RefusedAttempt:
		a.Error, a.Note = -5, "User does not exist"
	case RefusedTransaction:
		a.Error, a.Note = -6, "Transaction does not exist"
	case RefusedCancelled:
		a.Error, a.Note = -9, "Transaction cancelled"
	default:
		a.Error, a.Note = -8, "Error in request from click"
	}
	return a
}

func (c ClickAdapter) Status(ctx context.Context, transaction string) (Report, error) {
	if c.Remote == nil {
		return Report{}, ErrUnavailable
	}
	return c.Remote.Status(ctx, transaction)
}

func (c ClickAdapter) Refund(ctx context.Context, transaction string) error {
	if c.Remote == nil {
		return ErrUnavailable
	}
	return c.Remote.Refund(ctx, transaction)
}

// ClickConnection binds the adapter to a store.
func ClickConnection(rec Recorder, a ClickAdapter) Connection {
	return Connection{Recorder: rec, Merchant: a.Merchant, Service: a.Service, Adapter: a}
}

var errClickSandbox = errors.New("invalid CLICK sandbox")

// ParseClickSandbox reads the test configuration of one store. It refuses the
// real payment page of CLICK. The error never repeats the input.
func ParseClickSandbox(raw string) (Connection, error) {
	var b struct {
		Organization string `json:"organization_id"`
		Store        string `json:"store_id"`
		Branch       string `json:"branch_id,omitempty"`
		Drain        bool   `json:"drain,omitempty"`
		Actor        string `json:"actor_id"`
		Merchant     string `json:"merchant_id"`
		Service      string `json:"service_id"`
		Secret       string `json:"secret_key"`
		Pay          string `json:"pay_url"`
	}
	d := json.NewDecoder(bytes.NewReader([]byte(raw)))
	d.DisallowUnknownFields()
	if d.Decode(&b) != nil || d.Decode(new(any)) != io.EOF {
		return Connection{}, errClickSandbox
	}
	u, err := url.Parse(b.Pay)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return Connection{}, errClickSandbox
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "click.uz" || strings.HasSuffix(host, ".click.uz") || b.Organization == "" || b.Store == "" || b.Actor == "" || len(b.Secret) < 16 ||
		!providerID.MatchString(b.Merchant) || !providerID.MatchString(b.Service) {
		return Connection{}, errClickSandbox
	}
	c := ClickConnection(Recorder{b.Organization, b.Store, b.Actor}, ClickAdapter{Merchant: b.Merchant, Service: b.Service, Key: Secret(b.Secret), Pay: b.Pay})
	c.Branch, c.Drain = strings.ToLower(b.Branch), b.Drain
	if c.Branch != "" && !branchID.MatchString(c.Branch) {
		return Connection{}, errClickSandbox
	}
	return c, nil
}

// ParseClickSandboxes accepts one existing fixture or a list of isolated branch
// fixtures. A merchant/service has exactly one owner in the process, and an
// explicit branch does not overlap a store-wide account.
func ParseClickSandboxes(raw string) ([]Connection, error) {
	if !strings.HasPrefix(strings.TrimSpace(raw), "[") {
		c, err := ParseClickSandbox(raw)
		if err != nil {
			return nil, err
		}
		return []Connection{c}, nil
	}
	var configs []json.RawMessage
	if json.Unmarshal([]byte(raw), &configs) != nil || len(configs) == 0 || len(configs) > 32 {
		return nil, errClickSandbox
	}
	var out []Connection
	for _, v := range configs {
		c, err := ParseClickSandbox(string(v))
		if err != nil {
			return nil, err
		}
		for _, old := range out {
			if old.Merchant == c.Merchant && old.Service == c.Service {
				return nil, errClickSandbox
			}
			if old.Organization == c.Organization && old.Store == c.Store && !old.Drain && !c.Drain && (old.Branch == "" || c.Branch == "" || old.Branch == c.Branch) {
				return nil, errClickSandbox
			}
		}
		out = append(out, c)
	}
	return out, nil
}
