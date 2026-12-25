package orders

import "testing"

func TestSearch(t *testing.T) {
	for text, want := range map[string]struct {
		text   string
		number int64
	}{
		"№1001":                {"№1001", 1001},
		"№ 1001":               {"№1001", 1001},
		"#1001":                {"№1001", 1001},
		"N1001":                {"№1001", 1001},
		"1001":                 {"1001", 1001},
		"#00000001":            {"#00000001", 1},
		"#4a7b66ac":            {"#4a7b66ac", 0},
		"Ali":                  {"Ali", 0},
		"+99890":               {"+99890", 0},
		"":                     {"", 0},
		"№9999999999999999999": {"№9999999999999999999", 0},
	} {
		got, number := Search(text)
		if got != want.text || (number == nil) != (want.number == 0) || number != nil && *number != want.number {
			t.Errorf("%q: got %q and %v", text, got, number)
		}
	}
	if Label(1001) != "№1001" {
		t.Error(Label(1001))
	}
}
