package customer

import "testing"

func TestPeople(t *testing.T) {
	ali, vali := Person{"Ali", "+998901112233"}, Person{"Vali", "+998901112244"}
	for name, tc := range map[string]struct {
		contact, recipient, phone string
		want                      People
	}{
		"the orderer collects":          {"Ali, +998901112233", "", "", People{ali, ali, false}},
		"the orderer gets a delivery":   {"Ali, +998901112233", "", "+998901112233", People{ali, ali, false}},
		"another person collects":       {"Ali, +998901112233", "Vali, +998901112244", "", People{ali, vali, true}},
		"another person gets delivery":  {"Ali, +998901112233", "Vali", "+998901112244", People{ali, vali, true}},
		"a comma in the name":           {"Karimov, Ali, +998901112233", "", "", People{Person{"Karimov, Ali", "+998901112233"}, Person{"Karimov, Ali", "+998901112233"}, false}},
		"only a phone":                  {"+998901112233", "", "+998901112233", People{Person{"", "+998901112233"}, Person{"", "+998901112233"}, false}},
		"only a name":                   {"Ali", "", "", People{Person{Name: "Ali"}, Person{Name: "Ali"}, false}},
		"no contact":                    {"Telegram", "", "", People{}},
		"no contact, other phone":       {"Telegram", "", "+998901112244", People{Person{}, Person{"", "+998901112244"}, true}},
		"a stored phone of zeros":       {"Ali, +998000000000", "", "", People{Person{"Ali", "+998000000000"}, Person{"Ali", "+998000000000"}, false}},
		"a sale of the staff, delivery": {"Table 5", "", "+998901112244", People{Person{Name: "Table 5"}, Person{"", "+998901112244"}, true}},
	} {
		if got := PeopleOf(tc.contact, tc.recipient, tc.phone); got != tc.want {
			t.Errorf("%s: got %+v, want %+v", name, got, tc.want)
		}
	}
}
