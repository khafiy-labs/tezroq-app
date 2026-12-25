package events

import (
	"strings"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/database/dbsql"
)

func TestPlanText(t *testing.T) {
	// 18:30 UTC is 23:30 in Tashkent on the same day, and 19:30 is the next day.
	end := time.Date(2026, 1, 31, 18, 30, 0, 0, time.UTC)
	notice := func(kind string, change func(*dbsql.GetPlanNoticeRow)) dbsql.GetPlanNoticeRow {
		n := dbsql.GetPlanNoticeRow{Kind: kind, StoreName: "Atlas", PlanUz: "Boshlang‘ich", PlanRu: "Начальный", EndsAt: end, AccessUntil: end.Add(72 * time.Hour)}
		change(&n)
		return n
	}
	usage := func(metric string, used, amount, extra int64, level int32) dbsql.GetPlanNoticeRow {
		return notice("usage", func(n *dbsql.GetPlanNoticeRow) {
			n.Metric, n.Used, n.Amount, n.Extra, n.Level = metric, used, amount, extra, level
		})
	}
	level := func(l int32) dbsql.GetPlanNoticeRow {
		return notice("expiry", func(n *dbsql.GetPlanNoticeRow) { n.Level = l })
	}
	for _, c := range []struct {
		n      dbsql.GetPlanNoticeRow
		uz, ru string
	}{
		{notice("request", func(*dbsql.GetPlanNoticeRow) {}), "Boshlang‘ich tarifini so‘radi", "запросил тариф Начальный"},
		{usage("orders", 14, 20, 5, 70), "14 / 20. Limitning 70% ishlatildi", "Использовано 70% лимита"},
		{usage("orders", 20, 20, 5, 100), "ko‘pi bilan 5 ta qo‘shimcha", "не больше 5 дополнительных"},
		{usage("storage_bytes", 200<<20, 200<<20, 0, 100), "200 MB / 200 MB. Limit tugadi", "Добавить новое нельзя"},
		{level(7), "31.01.2026 23:30 da tugaydi", "закончится 31.01.2026 23:30"},
		{level(0), "03.02.2026 23:30 gacha ishlaydi", "работают до 03.02.2026 23:30"},
		{level(-1), "Endi Free limitlari", "Теперь действуют лимиты Free"},
	} {
		for ru, want := range map[bool]string{false: c.uz, true: c.ru} {
			got := planText(c.n, ru)
			if !strings.Contains(got, want) || !strings.Contains(got, "Atlas") || strings.Contains(got, "%!") {
				t.Errorf("%q has no %q", got, want)
			}
		}
	}
}
