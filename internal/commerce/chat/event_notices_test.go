package chat

import (
	"strings"
	"testing"
)

func TestEventNoticeText(t *testing.T) {
	const quote = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
	for _, c := range []struct {
		kind    string
		version int
		uz, ru  string
	}{
		{"offer", 1, "#c1f90ae7 · Do‘kon sizga narx taklifi yubordi.", "Магазин отправил вам предложение цены."},
		{"offer", 2, "#c1f90ae7 · Do‘kon narx taklifini yangiladi.", "Магазин обновил предложение цены."},
		{"created", 0, "№1001 · Buyurtmangiz yaratildi.", "Ваш заказ создан."},
		{"payment", 0, "№1001 · Do‘kon to‘lovingizni qabul qildi.", "Магазин принял вашу оплату."},
		{"receipt_rejected", 0, "№1001 · Chek qabul qilinmadi.", "Чек не принят."},
		{"handover", 0, "№1001 · Buyurtma topshirildi. Xaridingiz uchun rahmat.", "Заказ выдан. Спасибо за покупку."},
		{"handover_unpaid", 0, "№1001 · Buyurtma topshirildi. To‘lov kutilmoqda.", "Заказ выдан. Ожидает оплаты."},
	} {
		got := eventNoticeText("Navro‘z", orderFacts{label: "№1001"}, quote, c.version, c.kind)
		lines := strings.Split(got, "\n")
		if len(lines) != 3 || lines[0] != "Navro‘z" || !strings.HasPrefix(lines[1], c.uz) || !strings.HasPrefix(lines[2], c.ru) {
			t.Fatalf("%s: wrong text %q", c.kind, got)
		}
		// A handover has no next step in the store. Each other notice names it in the two languages.
		if !strings.HasPrefix(c.kind, "handover") && (!strings.HasSuffix(lines[1], " do‘konni oching.") || !strings.Contains(lines[2], " Откройте магазин, чтобы увидеть")) {
			t.Errorf("%s: no next step in %q", c.kind, got)
		}
	}
}
