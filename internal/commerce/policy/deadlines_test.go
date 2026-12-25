package policy

import (
	"testing"
	"time"
)

func TestDeadlines(t *testing.T) {
	d := DefaultDeadlines()
	if !d.Valid() || d.Hold("cash") != 24*time.Hour || d.Hold("transfer") != 15*time.Minute || d.Quote != 4320 || d.Pickup != 2880 || d.IndividualPayment != 1440 || d.ReceiptReview != 1440 {
		t.Fatal(d)
	}
	if (Terms{}).EffectiveDeadlines() != d {
		t.Fatal("missing legacy defaults")
	}
	d.CashHold = 0
	if d.Valid() || (&Terms{Deadlines: &d}).invalid() != "terms.deadlines" {
		t.Fatal("invalid accepted")
	}
	d.CashHold = 60
	if !d.Valid() || d.Hold("cash") != time.Hour {
		t.Fatal(d)
	}
}
