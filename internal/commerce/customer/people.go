package customer

import (
	"regexp"
	"strings"
)

type Person struct {
	Name  string `json:"name"`
	Phone string `json:"phone"`
}

// People tells who placed an order and who receives it.
type People struct {
	Orderer   Person `json:"orderer"`
	Recipient Person `json:"recipient"`
	// Other is true when another person receives the order.
	Other bool `json:"other_recipient"`
}

// An order stores a person as "name, phone". Each part can be absent.
var contactPhone = regexp.MustCompile(`(?:^|, )(\+[1-9][0-9]{7,14})$`)

func splitContact(text string) Person {
	at := contactPhone.FindStringSubmatchIndex(text)
	if at == nil {
		if text == unnamed {
			text = ""
		}
		return Person{Name: text}
	}
	return Person{Name: strings.TrimSpace(text[:at[0]]), Phone: text[at[2]:]}
}

// PeopleOf reads the contact columns of an order. The phone is set only for a
// delivery. A profile name in Telegram never appears as the recipient of a
// delivery: without a typed name, the name stays empty.
func PeopleOf(contact, recipient, phone string) People {
	p := People{Orderer: splitContact(contact)}
	switch {
	case recipient != "" && phone == "":
		p.Recipient, p.Other = splitContact(recipient), true
	case recipient != "":
		p.Recipient, p.Other = Person{recipient, phone}, true
	case phone != "" && phone != p.Orderer.Phone:
		p.Recipient, p.Other = Person{Phone: phone}, true
	default:
		p.Recipient = p.Orderer
	}
	return p
}
