package policy

import (
	"encoding/json"
	"strings"
)

// DeliveryRatesAvailable distinguishes an explicitly configured free rate
// from unknown, incomplete or invalid rates. A null or absent flat fee is
// never silently interpreted as zero. Zoned tariffs require at least one
// named nonnegative zone; an empty list cannot make delivery available.
func DeliveryRatesAvailable(raw []byte) bool {
	var d struct {
		Flat     *int64
		FreeFrom *int64
		Zones    map[string]*int64
	}
	if json.Unmarshal(raw, &d) != nil || d.FreeFrom != nil && *d.FreeFrom < 0 {
		return false
	}
	if d.Zones != nil {
		if len(d.Zones) == 0 {
			return false
		}
		for name, fee := range d.Zones {
			if strings.TrimSpace(name) == "" || fee == nil || *fee < 0 {
				return false
			}
		}
		return true
	}
	return d.Flat != nil && *d.Flat >= 0
}
