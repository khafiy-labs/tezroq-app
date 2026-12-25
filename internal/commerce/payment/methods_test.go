package payment

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestOrderPaymentStatus(t *testing.T) {
	for name, c := range map[string]struct {
		f      facts
		status string
		due    int64
	}{
		"new":                      {facts{Order: "pending", Total: 450, Advance: 225}, Unpaid, 225},
		"advance paid":             {facts{Order: "pending", Total: 450, Advance: 225, Received: 225}, Partial, 225},
		"receipt under review":     {facts{Order: "pending", Total: 450, Advance: 225, AttemptStatus: PendingReview}, PendingReview, 225},
		"receipt refused":          {facts{Order: "pending", Total: 450, Advance: 225, AttemptStatus: Rejected}, Rejected, 225},
		"balance under review":     {facts{Order: "ready", Total: 450, Received: 225, AttemptStatus: PendingReview}, PendingReview, 225},
		"seller recorded it first": {facts{Order: "pending", Total: 450, Received: 450, AttemptStatus: PendingReview}, Paid, 0},
		"full refund":              {facts{Order: "cancelled", Total: 450, Received: 225, Refunded: 225}, Refunded, 0},
		"paid again":               {facts{Order: "pending", Total: 450, Received: 900, Refunded: 450}, Paid, 0},
		"completed, part refunded": {facts{Order: "completed", Total: 450, Received: 450, Refunded: 50}, Paid, 0},
		"open, part refunded":      {facts{Order: "ready", Total: 450, Received: 450, Refunded: 50}, Partial, 50},
		"cancelled without money":  {facts{Order: "cancelled", Total: 450}, Unpaid, 0},
		"free":                     {facts{Order: "pending"}, Paid, 0},
	} {
		if status, due := c.f.status(), c.f.due(); status != c.status || due != c.due {
			t.Errorf("%s: %s %d, want %s %d", name, status, due, c.status, c.due)
		}
	}
}

func TestMethodChange(t *testing.T) {
	now := time.Now()
	zero, on, off := int64(0), true, false
	text := func(v string) *string { return &v }
	card := Details{Kind: "card", Holder: "Ali", Account: "0000 1111-2222 3333"}
	saved := Details{Kind: "card", Holder: "Ali", Account: "0000111122223333"}
	ready := setting{Method: Transfer, Details: &saved, Confirmed: &now}
	bank := Details{Kind: "bank", Holder: "Ali", Account: "00001111222233334444", Bank: "Sinov", BankCode: "00001"}
	noCode, short, sameTail := bank, card, saved
	noCode.BankCode, short.Account, sameTail.Account = "", "123", "9999111122223333"
	kept := Details{Kind: "card", Holder: "Vali"}
	for name, c := range map[string]struct {
		from setting
		c    change
		want string
	}{
		"turn on":                   {ready, change{Expected: &zero, Enabled: &on}, ""},
		"details and confirmation":  {setting{Method: Transfer}, change{Expected: &zero, Enabled: &on, Details: &card, Confirmed: true}, ""},
		"bank account":              {setting{Method: Transfer}, change{Expected: &zero, Enabled: &on, Details: &bank, Confirmed: true}, ""},
		"same details":              {ready, change{Expected: &zero, Enabled: &on, Details: &card}, ""},
		"same last digits":          {ready, change{Expected: &zero, Enabled: &on, Details: &sameTail}, "DETAILS_NOT_CONFIRMED"},
		"new holder, kept account":  {ready, change{Expected: &zero, Enabled: &off, Details: &kept}, ""},
		"new holder needs a yes":    {ready, change{Expected: &zero, Enabled: &on, Details: &kept}, "DETAILS_NOT_CONFIRMED"},
		"nothing to confirm":        {setting{Method: Transfer}, change{Expected: &zero, Confirmed: true}, "INVALID_FIELD"},
		"no version":                {ready, change{Enabled: &on}, "INVALID_FIELD"},
		"no bank code":              {ready, change{Expected: &zero, Details: &noCode}, "INVALID_FIELD"},
		"short number":              {ready, change{Expected: &zero, Details: &short}, "INVALID_FIELD"},
		"details of cash":           {setting{Method: Cash}, change{Expected: &zero, Details: &card}, "INVALID_FIELD"},
		"click stays off":           {setting{Method: Click}, change{Expected: &zero, Enabled: &on}, "PROVIDER_UNAVAILABLE"},
		"phone in the text":         {ready, change{Expected: &zero, Instruction: text("Savol: +998 90 123 45 67\nSTIR 123456789")}, ""},
		"account in the text":       {ready, change{Expected: &zero, Instruction: text("0000-1111-2222-3333")}, "ACCOUNT_IN_TEXT"},
		"CVV":                       {ready, change{Expected: &zero, Instruction: text("cvv2 ni yozing")}, "SECRET_REQUEST"},
		"PIN":                       {ready, change{Expected: &zero, Instruction: text("PIN-kodni yuboring")}, "SECRET_REQUEST"},
		"Russian PIN":               {ready, change{Expected: &zero, Instruction: text("Пришлите ПИН-код")}, "SECRET_REQUEST"},
		"SMS code":                  {ready, change{Expected: &zero, Instruction: text("SMS kodni ayting")}, "SECRET_REQUEST"},
		"words that contain a code": {ready, change{Expected: &zero, Instruction: text("Shopping: спина, pink")}, ""},
		"long text":                 {ready, change{Expected: &zero, Instruction: text(strings.Repeat("a", maxInstruct+1))}, "INVALID_FIELD"},
	} {
		got, err := c.c.apply(c.from, now)
		var e methodError
		if errors.As(err, &e); e.code != c.want || err != nil && c.want == "" {
			t.Errorf("%s: %v, want %q", name, err, c.want)
		}
		if err == nil && got.Version != 1 {
			t.Errorf("%s: version %d", name, got.Version)
		}
	}
}

func TestDetailsStayOutOfLogs(t *testing.T) {
	d := Details{Kind: "card", Holder: "Ali", Account: "0000111122223333"}
	for _, format := range []string{"%v", "%+v", "%#v", "%s"} {
		for _, v := range []any{d, &d, setting{Details: &d}.public().Details} {
			if out := fmt.Sprintf(format, v); strings.Contains(out, d.Account) {
				t.Errorf("%s prints the account", format)
			}
		}
	}
	if d.Account == "" {
		t.Fatal("masking changed the original")
	}
}

func TestIndividualPaymentCurrentDue(t *testing.T) {
	for _, c := range []struct {
		timing         string
		received, want int64
	}{
		{"advance", 0, 9600000}, {"advance", 9000000, 600000}, {"advance", 9600000, 0}, {"advance", 10000000, 0}, {"full", 9000000, 23000000}, {"receipt", 0, 0},
	} {
		f := facts{Order: "pending", Source: "quote", Timing: c.timing, Total: 32000000, Advance: 9600000, Received: c.received}
		if f.due() != c.want || f.summary().Remaining != 32000000-c.received {
			t.Fatalf("%+v got %+v", c, f.summary())
		}
	}
}
