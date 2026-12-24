# B21 P3 · yopiq birinchi savdo sinovi (KHA-150)

2026-12-25, Asia/Tashkent. Dasturiy asos: integration/b21-v2.2
`8f8c534f6b7a1a0efc90cff8409c7a513c20cc02` (KHA-149).
Bu PR faqat sinov va uning dalilini qo‘shadi; production kodini o‘zgartirmaydi.

## Muhit va dalil chegarasi

PostgreSQL 17.7 disposable test klasteri. Test harness har bir ssenariy uchun
yangi DB yaratadi va oxirida uni o‘chiradi. API/worker ayni runtime rollaridan
foydalanadi. Telegram uchun local fake transport, test bot va haqiqiy
imzo tekshiruvchi Mini App autentifikatsiya kodi ishlatilgan. Telegram,
bank, CLICK, kuryer va ishlab turgan saytga so‘rov yuborilmagan.

Admin va Mini App UI alohida Chromium sinovlarida o‘sha API shartnomalari
asosida mock javoblar bilan tekshirildi. Bu haqiqiy telefon/Telegram
ilovasidagi jonli pilot emas; P7 va haqiqiy provayder tekshiruvi alohida.

## Qabul mezonlari

| Mezon | Tekshiruv | Natija |
|---|---|---|
| D20 | `database/bot_owner_test.go`: oldindan mavjud test botni ulash, webhook /start, imzolangan Mini App login, 249 000 so‘mlik tayyor mahsulot, cash + pickup; seller tasdiq, tayyor, physical handover, cash receipt, complete | O‘tdi. Bir order, bir reservation, bir receipt, bir handover; barcha amallar replay; pulsiz yakunlash ikki joyda rad. |
| B12 | Shu test draft tester checkoutni ikki marta yuboradi; barcha DB jadvallarining oldin/keyin hashi solishtiriladi (faqat bot_test_orders o‘zgarishi kutiladi). Oddiy buyer uchun test yopiq; tester haqiqiy savdoga o‘ta olmaydi | O‘tdi. Live buyurtma, to‘lov, qoldiq, delivery va outbox o‘zgarmadi. |
| D04 | `database/atomic_order_test.go`: sotuvda oxirgi dona, ikki buyer, savat preview bron yaratmaydi; haqiqiy DB parallel urinishlari | O‘tdi. Faqat bitta xarid va bitta bron, rad etilgan yozuvlar tekshirildi. |
| D05 | Shu test default 24 soatni faol order snapshotidan tekshiradi; sintetik vaqtni o‘tkazib, haqiqiy worker parallel sweep, tasdiqlangan va uzaytirilgan bronlar, tushum va chek himoyasi | O‘tdi. Bitta cancellation, bitta release; tasdiqlangan bron saqlanadi. |
| A12 | Bot-owner D20 va atomic fixture: real physical handover, cash yo‘q paytda completion 409; receipt qayd etilgach completed | O‘tdi. |
| D18 | Atomic fixture besh dona bitta line return, original narx ulushi; aynan bir dona qabul qayta yuboriladi; damaged 0, excess deny | O‘tdi. Faqat yaroqli 1 dona stockga qaytdi; original order qayta ochilmadi. |
| C09/C10/A13/A27 | 320 000 → 70 000 refund, net 250 000 va qarz 0; ikki kassir ikki receipt bo‘yicha parallel refund; cancellation refund majburiyati | O‘tdi. 201/409, replay one disbursement, qaytmagan stock avtomatik oshmaydi. |

## Qayta ishga tushirish

Go versiyasi: 1.27.5. Faqat disposable PostgreSQL klasterida ishlating,
production DB URL bermang. Mavjud test role/bootstrap qoidalari
`database/grants_test.go` va repo AGENTS.md bo‘yicha.

```sh
# TEST_DATABASE_URL must be a disposable PostgreSQL cluster.
go test -race -count=1 -v ./database -run '^TestRuntimeGrants$/^clothing$/^(bot_owner|atomic_order|sales_state)$'
go vet ./...
go test -race ./internal/... ./tests ./apps/...
python3 -m unittest discover -s ops
pnpm exec tsc --noEmit
make web
pnpm exec playwright test -c tests/playwright.config.ts tests/order.spec.ts tests/daily-workspace.spec.ts tests/platform-bot.spec.ts --grep 'return approval|physical pickup|last unit|seller records payments|a tester checks|pending cash hold|draft store opens|new token does not replace|refused or cancelled connection' --workers=2
```

Natija: PostgreSQL 3 haqiqiy subtest PASS, 23.805s. Chromium 10/10 PASS,
27.0s; Go vet/race, TS va 14 migration/ops testlar PASS. P3 dasturiy
yopiq sinov o‘tdi; real Telegram/telefon pilot, CLICK va tashqi yetkazish
bu natija asosida avtomatik yoqilmaydi. Integration branchda keyingi P4
bosqichiga o‘tish mumkin; main/deploy alohida yakuniy gate.
