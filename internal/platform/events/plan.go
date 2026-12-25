package events

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
)

// The request goes to the plan operators, and the notice goes to the owners.
const (
	planRequested = "plan.request_submitted.v1"
	planNotice    = "plan.notice.v1"
)

// planMessage has the text of a plan event and the people that must still get
// it. An event without a text needs no delivery.
func planMessage(ctx context.Context, tx pgx.Tx, id string) (func(string) string, []target, error) {
	q := dbsql.New(tx)
	notices, err := q.GetPlanNotice(ctx, id)
	if err != nil || len(notices) == 0 {
		return nil, nil, err
	}
	people, err := q.ListPlanNoticeTargets(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	targets := make([]target, len(people))
	for i, p := range people {
		targets[i] = target{user: p.UserID, locale: p.Locale, channel: p.Channel, address: p.Address, chat: p.ChatID}
	}
	return func(locale string) string { return planText(notices[0], locale == "ru") }, targets, nil
}

var planMetrics = map[string][2]string{
	"products":      {"mahsulotlar", "товары"},
	"skus":          {"variantlar (SKU)", "варианты (SKU)"},
	"orders":        {"shu oydagi buyurtmalar", "заказы за месяц"},
	"staff":         {"xodimlar", "сотрудники"},
	"categories":    {"kategoriyalar", "категории"},
	"storage_bytes": {"rasmlar hajmi", "объём фото"},
	"import_rows":   {"shu oydagi import qatorlari", "строки импорта за месяц"},
}

func planAmount(metric string, n int64) string {
	if metric == "storage_bytes" {
		return fmt.Sprintf("%d MB", n>>20)
	}
	return fmt.Sprint(n)
}

var tashkent = time.FixedZone("Asia/Tashkent", 5*60*60)

// planText writes a service message. It has no offer and no contact.
func planText(n dbsql.GetPlanNoticeRow, ru bool) string {
	say := func(uz, russian string, args ...any) string {
		if ru {
			uz = russian
		}
		return fmt.Sprintf(uz, args...)
	}
	moment := func(t time.Time) string { return t.In(tashkent).Format("02.01.2006 15:04") }
	name := n.PlanUz
	if ru {
		name = n.PlanRu
	}
	if n.Kind == "request" {
		return say("“%s” do‘koni %s tarifini so‘radi. Arizani superadmin panelidagi “Arizalar” bo‘limida oching.",
			"Магазин «%s» запросил тариф %s. Откройте заявку в разделе «Заявки» панели суперадмина.", n.StoreName, name)
	}
	store := say("“%s” do‘koni.", "Магазин «%s».", n.StoreName)
	if n.Kind == "expiry" {
		kept := say("Ma’lumotlaringiz va eski buyurtmalar saqlanadi.", "Данные и старые заказы сохраняются.")
		switch {
		case n.Level > 0:
			return strings.Join([]string{store, say("%s tarifi %s da tugaydi.", "Тариф %s закончится %s.", name, moment(n.EndsAt))}, " ")
		case n.Level == 0:
			return strings.Join([]string{store, say("%s tarifi tugadi. Uning imkoniyatlari %s gacha ishlaydi, keyin Free limitlari amal qiladi.",
				"Тариф %s закончился. Его возможности работают до %s, затем действуют лимиты Free.", name, moment(n.AccessUntil)), kept}, " ")
		}
		return strings.Join([]string{store, say("%s tarifi tugadi. Endi Free limitlari amal qiladi.", "Тариф %s закончился. Теперь действуют лимиты Free.", name), kept}, " ")
	}
	metric := planMetrics[n.Metric][0]
	if ru {
		metric = planMetrics[n.Metric][1]
	}
	if metric == "" {
		metric = n.Metric
	}
	parts := []string{store, say("Tarif limiti: %s %s / %s.", "Лимит тарифа: %s %s / %s.", metric, planAmount(n.Metric, n.Used), planAmount(n.Metric, n.Amount))}
	switch {
	case n.Level < 100:
		parts = append(parts, say("Limitning %d%% ishlatildi.", "Использовано %d%% лимита.", n.Level))
	case n.Metric == "orders" && n.Extra > 0:
		parts = append(parts, say("Limit tugadi. Limitdan oshgan birinchi buyurtmadan keyin 24 soat ichida ko‘pi bilan %d ta qo‘shimcha buyurtma qabul qilinadi. Eski buyurtmalar davom etadi.",
			"Лимит исчерпан. В течение 24 часов после первого заказа сверх лимита можно принять не больше %d дополнительных заказов. Старые заказы продолжаются.", n.Extra))
	default:
		parts = append(parts, say("Limit tugadi. Yangisini qo‘shib bo‘lmaydi, mavjudlari ishlaydi.", "Лимит исчерпан. Добавить новое нельзя, существующее работает."))
	}
	return strings.Join(parts, " ")
}
