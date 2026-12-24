package payment

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
)

type clickFixture struct {
	Merchant string            `json:"merchant_id"`
	Service  string            `json:"service_id"`
	Key      string            `json:"secret_key"`
	Prepare  map[string]string `json:"prepare"`
	Complete map[string]string `json:"complete"`
}

func form(fields map[string]string) url.Values {
	out := url.Values{}
	for k, v := range fields {
		out.Set(k, v)
	}
	return out
}

// The signatures of the fixture were computed without this package.
func TestClickVerify(t *testing.T) {
	raw, err := os.ReadFile("testdata/click.json")
	if err != nil {
		t.Fatal(err)
	}
	var f clickFixture
	if err = json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	c := ClickAdapter{Merchant: f.Merchant, Service: f.Service, Key: Secret(f.Key)}
	attempt := f.Prepare["merchant_trans_id"]
	if n, why := c.Verify([]byte(form(f.Prepare).Encode())); why != "" || n != (Notice{Transaction: "900001", Attempt: attempt, Minor: 45_000_000, Currency: "UZS"}) {
		t.Fatalf("prepare: %q %+v", why, n)
	}
	if n, why := c.Verify([]byte(form(f.Complete).Encode())); why != "" || n != (Notice{Complete: true, Transaction: "900001", Attempt: attempt, Prepared: 17, Minor: 45_000_000, Currency: "UZS"}) {
		t.Fatalf("complete: %q %+v", why, n)
	}
	for _, name := range []string{"click_trans_id", "service_id", "merchant_trans_id", "merchant_prepare_id", "amount", "sign_time", "sign_string"} {
		bad := form(f.Complete)
		bad.Set(name, bad.Get(name)+"1")
		if _, why := c.Verify([]byte(bad.Encode())); why != RefusedSignature {
			t.Errorf("changed %s: %q", name, why)
		}
	}
	for name, c := range map[string]struct {
		change func(url.Values)
		want   Refusal
	}{
		"other service":   {func(v url.Values) { v.Set("service_id", "35") }, RefusedRequest},
		"action":          {func(v url.Values) { v.Set("action", "2") }, RefusedAction},
		"no prepare ID":   {func(v url.Values) { v.Del("merchant_prepare_id") }, RefusedRequest},
		"fraction":        {func(v url.Values) { v.Set("amount", "450000.001") }, RefusedAmount},
		"negative":        {func(v url.Values) { v.Set("amount", "-450000") }, RefusedAmount},
		"exponent":        {func(v url.Values) { v.Set("amount", "45e4") }, RefusedAmount},
		"huge":            {func(v url.Values) { v.Set("amount", strings.Repeat("9", 30)) }, RefusedAmount},
		"repeated amount": {func(v url.Values) { v.Add("amount", "1") }, RefusedRequest},
	} {
		bad := form(f.Complete)
		c.change(bad)
		a := ClickAdapter{Merchant: f.Merchant, Service: f.Service, Key: Secret(f.Key)}
		bad.Set("sign_string", a.sign(bad))
		if _, why := a.Verify([]byte(bad.Encode())); why != c.want {
			t.Errorf("%s: %q, want %q", name, why, c.want)
		}
	}
	c.Key = ""
	unsigned := form(f.Prepare)
	unsigned.Set("sign_string", c.sign(unsigned))
	if _, why := c.Verify([]byte(unsigned.Encode())); why != RefusedSignature {
		t.Error("an adapter without a key accepts a callback")
	}
}

func TestClickAmount(t *testing.T) {
	for v, want := range map[string]int64{"1": 100, "1.5": 150, "1.05": 105, "1000.0000": 100_000, "0.01": 1, "0": 0, "": 0, "1.": 0, "1,5": 0, " 1": 0} {
		if n, ok := tiyin(v); n != want || ok != (want > 0) {
			t.Errorf("%q: %d %v, want %d", v, n, ok, want)
		}
	}
}

func TestClickStart(t *testing.T) {
	c := ClickAdapter{Merchant: "12", Service: "34", Key: "sandbox-key-not-real", Pay: "https://pay.example.test/services/pay"}
	a := Attempt{ID: "attempt", Status: "open", Minor: 45_000_005, Currency: "UZS"}
	link, err := c.Start(a, "https://shop.example.test/orders/1")
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if q.Get("amount") != "450000.05" || q.Get("transaction_param") != "attempt" || q.Get("service_id") != "34" || q.Get("merchant_id") != "12" ||
		q.Get("return_url") != "https://shop.example.test/orders/1" || strings.Contains(link, "sandbox-key") {
		t.Fatal(link)
	}
	a.Status = "accepted"
	if _, err = c.Start(a, ""); err == nil {
		t.Error("a paid attempt starts again")
	}
	if _, err = (ClickAdapter{}).Start(a, ""); err != ErrUnavailable {
		t.Error("no payment page", err)
	}
}

func TestClickSecretStaysHidden(t *testing.T) {
	const key = "sandbox-key-not-real"
	c, err := ParseClickSandbox(`{"organization_id":"o","store_id":"s","actor_id":"a","merchant_id":"12","service_id":"34","secret_key":"` + key + `","pay_url":"https://pay.example.test"}`)
	if err != nil {
		t.Fatal(err)
	}
	for _, format := range []string{"%v", "%+v", "%#v", "%s", "%q", "%x", "%d"} {
		out := fmt.Sprintf(format, c)
		if strings.Contains(out, key) || strings.Contains(out, fmt.Sprintf("%x", key)) {
			t.Errorf("%s prints the secret", format)
		}
	}
	if raw, err := json.Marshal(c.Adapter); err != nil || strings.Contains(string(raw), key) {
		t.Error("JSON has the secret", err)
	}
	for _, page := range []string{"https://my.click.uz/services/pay", "https://MY.CLICK.UZ./x", "https://click.uz", "javascript:1", ""} {
		if _, err := ParseClickSandbox(`{"organization_id":"o","store_id":"s","actor_id":"a","merchant_id":"12","service_id":"34","secret_key":"` + key + `","pay_url":"` + page + `"}`); err == nil {
			t.Errorf("the sandbox accepts %q", page)
		}
	}
}

func TestClickMultipleBranchAccounts(t *testing.T) {
	fixture := func(service, branch string, drain bool) string {
		return fmt.Sprintf(`{"organization_id":"o","store_id":"s","actor_id":"a","merchant_id":"12","service_id":"%s","branch_id":"%s","drain":%t,"secret_key":"sandbox-key-not-real","pay_url":"https://pay.example.test/pay"}`, service, branch, drain)
	}
	a, b := "d0000000-0000-4000-8000-0000000e3001", "d0000000-0000-4000-8000-0000000e3002"
	list := func(left, right string) string { return "[" + left + "," + right + "]" }
	ok, err := ParseClickSandboxes(list(fixture("34", a, false), fixture("35", b, false)))
	if err != nil || len(ok) != 2 || ok[1].Branch != b {
		t.Fatal("branch accounts", err)
	}
	for _, raw := range []string{list(fixture("34", a, false), fixture("34", b, false)), list(fixture("34", a, false), fixture("35", a, false)), list(fixture("34", "", false), fixture("35", b, false)), fixture("34", "not-a-branch", false)} {
		if _, err = ParseClickSandboxes(raw); err == nil {
			t.Fatal("overlapping or invalid test account accepted")
		}
	}
	ok, err = ParseClickSandboxes(list(fixture("34", a, true), fixture("35", a, false)))
	if err != nil || len(ok) != 2 || !ok[0].Drain {
		t.Fatal("draining branch account", err)
	}
}
