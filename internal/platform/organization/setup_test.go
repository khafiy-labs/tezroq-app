package organization

import "testing"

func TestBuyerPresentation(t *testing.T) {
	yes, no := true, false
	for _, tc := range []struct {
		answers  Answers
		category string
		date     *bool
	}{
		{Answers{Industry: "clothing", Preparation: "ready"}, "clothing", &no},
		{Answers{Industry: "clothing", Preparation: "made"}, "clothing", nil},
		{Answers{Industry: "cosmetics", Preparation: "ready"}, "cosmetics", &no},
		{Answers{Industry: "flowers", Preparation: "ready"}, "flowers", nil},
		{Answers{Industry: "clothing", Preparation: "ready", Date: &yes}, "clothing", &yes},
		{Answers{Industry: "furniture", Date: &no}, "furniture", &no},
		{Answers{Industry: "private"}, "", nil},
	} {
		category, date := tc.answers.BuyerPresentation()
		if category != tc.category || (date == nil) != (tc.date == nil) || date != nil && *date != *tc.date {
			t.Fatalf("%+v: unexpected presentation %s %v", tc.answers, category, date)
		}
	}
}
