package chat

import (
	"strings"
	"testing"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
)

func TestNoticeText(t *testing.T) {
	facts := orderFacts{"№1001", peopleText(customer.PeopleOf("Ali, +998901112233", "Vali, +998901112244", ""))}
	const people = "\nBuyurtmachi / Заказчик: Ali\nQabul qiluvchi / Получатель: Vali"
	if got := noticeText("Atlas", facts, "ready"); got != "Atlas\nBuyurtma №1001 tayyor.\nЗаказ №1001 готов."+people {
		t.Error(got)
	}
	if got := eventNoticeText("Atlas", facts, "", 0, "created"); !strings.HasPrefix(got, "Atlas\n№1001 · ") || !strings.HasSuffix(got, people) {
		t.Error(got)
	}
	if got := eventNoticeText("Atlas", facts, "", 0, "payment"); strings.Contains(got, "Vali") {
		t.Error(got)
	}
	for _, p := range []customer.People{
		customer.PeopleOf("Ali, +998901112233", "", "+998901112233"),
		customer.PeopleOf("Telegram", "", "+998901112244"),
	} {
		if got := peopleText(p); got != "" {
			t.Errorf("%+v: %q", p, got)
		}
	}
	long := peopleText(customer.PeopleOf("Ali", strings.Repeat("Ж", 900)+"\nx", "+998901112244"))
	if !strings.HasSuffix(long, ": "+strings.Repeat("Ж", maxName)) {
		t.Error(long)
	}
}
