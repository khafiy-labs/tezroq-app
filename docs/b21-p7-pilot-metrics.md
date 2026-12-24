# P7 · Pilot o‘lchovlari (KHA-165)

2026-12-25. Dasturiy tayyorlik, **haqiqiy pilot natijasi emas**.
Asos: integration/b21-v2.2
`6882cf15be69745d30474440e1833eb455a5feed`.
KHA-164 [ochish shartlari](b21-p7-pilot-readiness.md) hali real sotuvchi
va egasining tasdig‘ini kutmoqda. Shu paytda lokal agregator tayyorlandi;
productionga yangi telemetriya, bot yoki ma’lumot eksporti ulanmagan.

## Ishlatish

`ops/pilot_metrics.py` faqat lokal JSONL faylni o‘qiydi. DB yoki tarmoq
ulanishi yo‘q; faylni o‘zgartirmaydi. Pilot ma’lumoti faqat ruxsat
berilgan do‘konlardan, tasdiqlangan va minimallashtirilgan eksport orqali.
Fixture hech qachon live deb belgilanmaydi.

```sh
python3 ops/pilot_metrics.py --mode test \
  --cutoff 2026-12-29T09:00:00+05:00 ./synthetic.jsonl
python3 -m unittest discover -s ops -p 'test_pilot_metrics.py' -v
```

`--mode live`, `demo` va `test` bir-biridan ajratiladi. Cutoff va
har bir hodisa timezone offsetli ISO 8601 bo‘lishi shart (UTCga
o‘tkaziladi). Cutoffdan keyingi hodisa natijaga kirmaydi. Demo va test
real ko‘rsatkichga kirmaydi; test hisobotida `synthetic: true`.
Nol denominator uchun `rate: null`, nol emas. Natija faqat
agregatlar; xom UUID, fayl nomi, matn va xatodagi maxfiy qiymat chiqmaydi.
100 ming hodisa va har satrga 16 KiB limit qo‘yilgan. Noto‘g‘ri schema,
bir xil ID bilan zid ma’lumot yoki manbalar aralashuvi butun hisobni
rad etadi.

## Hodisa shartnomasi

Har satr to‘liq bitta JSON obyekt. Majburiy umumiy maydonlar:
`event_id` va `store_id` ichki opaque UUID, `at`, `mode`,
`path` (inquiry/order) va `kind`. Har bir qo‘shimcha maydon faqat
quyidagi ro‘yxat bo‘yicha. UUIDlar psevdonim texnik bog‘lovchi;
Telegram ID, email, telefon, ism, manzil, token, chek/rasm, chat,
buyurtma mazmuni yoki erkin matnni hech qachon yubormang.

```json
{"event_id":"00000000-0000-4000-8000-000000000001","store_id":"00000000-0000-4000-8000-000000000002","at":"2026-12-20T09:00:00+05:00","mode":"test","path":"order","kind":"setup_started","arm":"A"}
```

| Hodisalar | Qo‘shimcha maydon |
| --- | --- |
| setup_started | arm: A/B/unassigned; bir do‘kon/yo‘lga birinchi ajratilgan guruh |
| panel_entered, product_saved, inquiry_form_saved, opened | yo‘q |
| bot_started, bot_confirmed, bot_opened, bot_tested | subject_id: bot ulanish urinishining UUIDsi, bot_kind: new/existing |
| inquiry_received, inquiry_answered, offer_sent, offer_accepted | subject_id: tegishli faktning UUIDsi |
| inquiry_to_offer, offer_to_order, cart_to_order | subject_id: boshlang‘ich faktning o‘sha UUIDsi; bog‘lanish serverda oldindan tekshiriladi |
| cart_started, cart_abandoned, order_received, order_completed | subject_id: savat yoki buyurtma UUIDsi |
| payment_confirmed | subject_id: **tasdiqlangan kirim yozuvi** UUIDsi, amount_minor: musbat UZS tiyin butun son (100 tiyin=1 so‘m) |
| exercise_completed | exercise: first_sample/test/change_setting, unaided: boolean |
| help_requested | stage: setup/catalog/bot/checkout/payment/delivery/settings/offer/other |
| module_disabled, module_missing | module: catalog/inventory/reservations/messages/delivery/orders/finance/settings |
| deadline_started, deadline_finished, late_payment, reservation_expired, review_failed, deadline_extended | subject_id: ayni muddat instansiyasi UUIDsi; deadline: quyidagi 6 koddan biri |
| service_attempted, service_succeeded, service_uncertain, service_reconciled, service_retried | subject_id: ayni xizmat urinish UUIDsi; service: cash/transfer/click/telegram/pickup/delivery |
| service_error | subject_id, service, error_code: unavailable/invalid/denied/timeout/uncertain/other |

Deadline kodlari: `cash_reservation`, `transfer`, `receipt_review`,
`offer_validity`, `individual_payment`, `pickup`. Yangi muddat
instansiyasiga yangi subject ID. Bitta instansiyada qo‘lda uzaytirish
alohida fakt va ID; 1 soatlik D23 qoida yettinchi sozlama emas.
Hisoblash v2.2 ning deadline server qoidalarini o‘zgartirmaydi.

Takroriy xabar ayni event_id bilan aynan bir xil bo‘lsa sanalmaydi.
Noyob fakt takror boshqa event_id bilan kelsa store/path/subject/kind/dimension
bo‘yicha bir marta; manba va asl hodisa vaqti eksportda barqaror bo‘lsin.
Kirim summasi yoki yo‘li zid bo‘lsa reject, bir hisobga ikki kirim yasalmaydi.
Uzaytirish, qayta urinish va xizmat xatosi uchun faqat haqiqiy alohida
amallar noyob event_id oladi; tap yoki qayta yuborilgan HTTP request
emas. ID boshqa do‘konga hech qanday aloqani anglatmaydi.

## Metrika izohlari

- Do‘kon/yo‘l bo‘yicha birinchi setupdan panelga va foydali natijaga
  (birinchi mahsulot yoki so‘rov formasi) vaqt; median, nearest-rank p90,
  natija yetishmaganlar soni cohort va count farqidan ko‘rinadi.
- 24 soat ochilish denominatori — cutoffdan ≥24h oldin boshlaganlar;
  7 kun foydalanish denominatori — cutoffdan ≥7d oldin ochganlar.
  Ochishdan oldingi hodisa foydalanish emas. So‘rov va buyurtma alohida;
  bir store ikki yo‘l tanlashi mumkin. A/B cohort alohida, kichik namuna
  sabab statistik ustunlik xulosasi chiqarilmaydi.
- Bot navbati: bir urinishda ketma-ket bosqichlar, oldingi bosqich
  bo‘lmasa keyingisi sanalmaydi; urinish va noyob do‘konlar alohida.
  Bot yaratish hamda mavjud bot ulash alohida. Mijozga qaysi bosqichda
  yordam kerakligi birinchi hafta bo‘yicha do‘kon soni, tap soni emas.
- Xizmat holati, noaniq javob, takror va noaniqlikni hal qilish vaqti;
  noaniq natija aniq bo‘lib qolmasa ochiq sanaladi. Muddatlar bo‘yicha
  yakunlangan kutish vaqti, ochiq instansiya yoshi, kech tushum, rad
  etilgan dalil, bron tugashi va qo‘lda uzaytirish soni. Boshi yo‘q
  hodisa alohida orphan bo‘ladi, tasodifiy nol vaqt emas.
- So‘rov, taklif, buyurtma, tasdiqlangan kirim alohida fakt;
  `gross_confirmed_receipts_uzs_minor` **yalpi tasdiqlangan kirim**,
  foyda yoki sof tushum emas. Haqiqiy reportdagi refund/komissiya va
  hisob jurnalini asl moliya reporti (KHA-85) bilan alohida solishtiring.
  Checkout urinishiga pul yozilmaydi. A26: sintetik 10 so‘rov, 3
  buyurtma, 2 kirim va 1 000 000 tiyin; dubl va demo/test aralashmasi
  natijani o‘zgartirmasligi sinovdan o‘tdi.
- Ushbu agregator berilgan davrgacha barcha ruxsatli eksport
  operatsiyalarini sanaydi; konversiya faqat exact bog‘langan subject
  bilan. Kuzatuvga kirish boshi yo‘q do‘konlar cohort denominatoriga
  kirmaydi, `stores_without_setup_start` bilan qayd qilinadi.
  Log/metric/trace/health (KHA-104) operational holatni tekshiradi,
  bu esa biznes pilotini o‘lchaydi; ikkalasi bir xil emas.

## Qabul dalillari

| Mezon | Mavjud sinov |
| --- | --- |
| D20 | KHA-150/KHA-162/KHA-163 `checkBotOwner` real disposable PG 249 000 so‘mlik sintetik buyurtma, bir receipt va fizik topshirish; mock transport |
| D11 | `database/atomic_order_test.go` D05/D11: yangi muddat yangi buyurtmaga, asl snapshot o‘zgarmaydi; eski taymer uzaytirilgan bronni bo‘shatmaydi. KHA-163 uch konfiguratsiya race PASS |
| A26 | `database/atomic_order_test.go` va `sales_policy_test.go`: so‘rov/buyurtma/kirim alohida, actual jurnal bilan solishtirish; agregator testida 10/3/2 mustaqil va replay |
| B01 | `tests/store-setup.spec.ts`: telefon qoralamasini kompyuterda davom ettirish; KHA-164 yakuniy 55 browser PASS |

Ops: 20/20 test PASS, shu jumladan 6 yangi lokal metrika testlari.
Sintetik beshta do‘konning uchta mashqi, vaqt chegaralari, A/B,
noyob receipt, 6 muddat va xizmat holatlari sinovdan o‘tdi. Ular real
sotuvchi emas.

## Haqiqiy pilot hali bajarilmadi

Egasi roziligi va §19 tasdiqlangach kamida 5 xil savdogar, ulardan kamida
bittasi tayyor ham buyurtmali mahsulot sotsin. Har biri telefonda yordam
olmasdan: (1) birinchi namuna, (2) yopiq sinov, (3) bitta sozlama
o‘zgarishi. Yordam so‘ragan yoki ishni tugatmagan holatlar ham qayd
etiladi, muvaffaqiyat sifatida qo‘shilmaydi. Har ishtirokchi ayni
do‘konga, rozilikka va davrga bog‘liq; 24h/7d tugamaguncha immature cohort.
Haqiqiy foydalanish, ishtirokchilar va natijalar hozircha noma’lum.
Texnik tayyorgarlik tugagan, ammo KHA-165 pilot natijasi egadan haqiqiy
ishtirokchilar va kuzatuv olinmaguncha Done bo‘lmaydi.
