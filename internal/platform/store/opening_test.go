package store

import "testing"

func TestOpeningOperations(t *testing.T) {
	for _, tc := range []struct {
		path, method string
		allowed      bool
	}{
		{"/api/v1/setup/draft", "PUT", true},
		{"/api/v1/invitations/accept", "POST", true},
		{"/api/v1/stores/shop/setup", "GET", true},
		{"/api/v1/stores/shop/products", "POST", true},
		{"/api/v1/stores/shop/inventory/movements", "POST", true},
		{"/api/v1/stores/shop/inventory/reservations", "GET", false},
		{"/api/v1/stores/shop/dashboard", "GET", false},
		{"/api/v1/stores/shop/orders", "GET", false},
		{"/api/v1/stores/shop/reports/sales", "GET", false},
		{"/api/v1/stores/foreign/categories", "POST", false},
		{"/api/v1/staff", "GET", false},
		{"/api/v1/platform/stores/foreign/bot", "PUT", true},
	} {
		if openingOperation(tc.path, tc.method, "shop") != tc.allowed {
			t.Errorf("%s %s: want %v", tc.method, tc.path, tc.allowed)
		}
	}
}
