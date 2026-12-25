package events

import (
	"context"
	"testing"
	"time"
)

func TestBackoff(t *testing.T) {
	for attempt := 1; attempt <= 8; attempt++ {
		base := time.Minute << (attempt - 1)
		a, b := retryDelay(attempt), retryDelay(attempt)
		if a < base || a >= base+base/2 || b < base || b >= base+base/2 {
			t.Fatal(attempt, a, b)
		}
	}
}

type provider struct {
	status PaymentStatus
	sends  int
	err    error
}

func (p *provider) Lookup(ctx context.Context, key string) (PaymentStatus, error) {
	if _, ok := ctx.Deadline(); !ok || key != "order" {
		panic("unbounded or wrong lookup")
	}
	return p.status, p.err
}
func (p *provider) Submit(_ context.Context, key string) error {
	if key != "order" {
		panic("wrong key")
	}
	p.sends++
	return context.DeadlineExceeded
}
func TestAmbiguousPayment(t *testing.T) {
	p := &provider{status: Absent}
	run := func() error { return EnsurePayment(t.Context(), p, "order") }
	if run() == nil {
		t.Fatal("expected timeout")
	}
	p.err = context.DeadlineExceeded
	if run() == nil {
		t.Fatal("lookup failed")
	}
	p.err = nil
	p.status = Unknown
	if run() == nil {
		t.Fatal("uncertain")
	}
	p.status = Applied
	if run() != nil || p.sends != 1 {
		t.Fatal(p.sends)
	}
}

func TestHourOutage(t *testing.T) {
	var elapsed time.Duration
	recipient := target{channel: "email", address: "admin@example.test"}
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		_, err := recipient.deliver(t.Context(), "", func(string, string, string) error {
			if elapsed < time.Hour {
				return context.DeadlineExceeded
			}
			return nil
		}, quotaText("ru"))
		if err == nil && elapsed >= time.Hour {
			return
		}
		elapsed += retryDelay(attempt)
	}
	t.Fatal("discarded during one-hour outage")
}
