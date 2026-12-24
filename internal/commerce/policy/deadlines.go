package policy

import "time"

// Deadlines are whole minutes. Storing all six in one immutable sales-policy
// version keeps old orders independent of future settings.
type Deadlines struct {
	CashHold          int `json:"cash_hold_minutes"`
	Transfer          int `json:"transfer_minutes"`
	ReceiptReview     int `json:"receipt_review_minutes"`
	Quote             int `json:"quote_minutes"`
	IndividualPayment int `json:"individual_payment_minutes"`
	Pickup            int `json:"pickup_minutes"`
}

func DefaultDeadlines() Deadlines {
	return Deadlines{1440, 15, 1440, 4320, 1440, 2880}
}

func (d Deadlines) Valid() bool {
	for _, v := range []int{d.CashHold, d.Transfer, d.ReceiptReview, d.Quote, d.IndividualPayment, d.Pickup} {
		if v < 1 || v > 525600 {
			return false
		}
	}
	return true
}

func (t Terms) EffectiveDeadlines() Deadlines {
	if t.Deadlines == nil {
		return DefaultDeadlines()
	}
	return *t.Deadlines
}

func (d Deadlines) Hold(method string) time.Duration {
	if method == "cash" {
		return time.Duration(d.CashHold) * time.Minute
	}
	return time.Duration(d.Transfer) * time.Minute
}
