package events

import (
	"errors"
	"testing"
)

func TestNotification(t *testing.T) {
	msg, err := (target{channel: "telegram", locale: "ru"}).deliver(t.Context(), "", nil, quotaText("ru"))
	if err != nil || msg == nil || *msg != "Добавлен новый товар. В лимите тарифа стало на одно место меньше." {
		t.Fatal("missing fallback")
	}
	recipient := target{channel: "email", locale: "uz-Latn", address: "admin@example.test"}
	called := false
	msg, err = recipient.deliver(t.Context(), "", func(to, _, body string) error {
		called = true
		if to != recipient.address || body != "Yangi mahsulot qo‘shildi. Tarif limitida bitta joy kamaydi." {
			t.Fatal("wrong email")
		}
		return nil
	}, quotaText("uz-Latn"))
	if !called || err != nil || msg != nil {
		t.Fatal("email delivery")
	}
	_, err = recipient.deliver(t.Context(), "", func(string, string, string) error { return errors.New("private") }, quotaText("uz-Latn"))
	if err == nil || err.Error() != "notification email unavailable" {
		t.Fatal("unsafe retry")
	}
}
