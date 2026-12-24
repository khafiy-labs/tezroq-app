package quote

import "github.com/khafiy-labs/tezroq-app/internal/commerce/policy"

// IndividualDue computes an explicitly agreed advance in UZS minor units.
// Only the percent advance is rounded, once, to whole so'm (half up).
// Decomposing by 10,000 avoids overflow even at the largest valid total.
func IndividualDue(total, delivery int64, timing, basis string, percent int, fixed *int64) (int64, error) {
	if total <= 0 || delivery < 0 || delivery > total {
		return 0, ErrInvalid
	}
	if timing == policy.Full || timing == policy.Receipt {
		if fixed != nil || basis != "" {
			return 0, ErrInvalid
		}
		if timing == policy.Full {
			return total, nil
		}
		return 0, nil
	}
	if timing != policy.Advance {
		return 0, ErrInvalid
	}
	base := total
	switch basis {
	case "", "total":
	case "merchandise":
		base -= delivery
	default:
		return 0, ErrInvalid
	}
	if base <= 0 {
		return 0, ErrInvalid
	}
	var due int64
	if fixed != nil {
		if percent != 0 || *fixed <= 0 || *fixed%100 != 0 || *fixed > base {
			return 0, ErrInvalid
		}
		due = *fixed
	} else {
		if percent < 1 || percent >= 100 {
			return 0, ErrInvalid
		}
		p := int64(percent)
		due = base/10000*p*100 + ((base%10000*p+5000)/10000)*100
	}
	if due <= 0 || due >= total || due > base {
		return 0, ErrInvalid
	}
	return due, nil
}
