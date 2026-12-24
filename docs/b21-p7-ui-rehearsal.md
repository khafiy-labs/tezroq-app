# B21 P7 · faol savdo yo‘llari (KHA-162)

2026-12-25, Asia/Tashkent. Tekshiruv asosi: integration/b21-v2.2
`3206e231fc36c77d3a30c92b8c9f901e5098bfaf` (KHA-161).
Bu ish P7 dasturiy sinovidir; pilot do‘konlarni ochmaydi va productionga
deploy qilmaydi.

## Muhit

- Lokal Chromium, 360/390 px va 1440 px, o‘zbekcha va ruscha;
  telefon klaviaturasi ochilgan holat uchun ko‘rinadigan ekran 390 px
  balandlikka qisqartirildi. Bu real OS klaviaturasi yoki Telegram ichidagi
  haqiqiy telefon sinovi emas.
- Browser testlari shartnomaga mos mock API bilan; PostgreSQL 17.7 yangi
  disposable bazalar va real API/worker rollari bilan alohida ishlaydi.
  Telegram transporti fake, bank/CLICK/kuryerga jonli so‘rov yo‘q.
- Uch yo‘l: tayyor kiyim va mustaqil checkout, qandolatning individual
  tayyorlash/ikkala buyurtma usuli, mebelning narx va muddat taklifi.

## Qabul mezonlari

| Mezon | Sinov dalili |
| --- | --- |
| A25 | `tests/store-setup.spec.ts`: P7 setup 6 test (Kiyim 360, Qandolat 390, Mebel 1440, UZ/RU). `tests/order.spec.ts`: P7 cash/pickup 6 test, individual taklif 6 test (360/390/1440, UZ/RU). Sahifa scrollWidth viewportga teng, tanlangan radio va holat matnda ko‘rinadi, tugmalar ishlaydi. |
| B13 | Setup: qisqa ekranda bo‘sh nom va tanlov xatolari, fokus, orqaga qaytish va takror bosishda bitta do‘kon. Buyer: noto‘g‘ri telefon, fokus/aria-invalid/xato matni, qayta tuzatish, pickup bo‘lsa yetkazish maydonlari yo‘q, bitta buyurtma. Mahalliy screenshotlar ko‘rildi. |
| B12 | `database/bot_owner_test.go`: signed buyer sessiyasi, test ikki marta yuboriladi, `bot_test_orders` dan boshqa barcha jadvallarning hashini oldin/keyin solishtiradi (shu jumladan yangi notice faktlari). Tester live checkoutga o‘ta olmaydi. |
| D20 | Shu test: mavjud mock bot, tayyor mahsulot 249 000 so‘m, cash/pickup; real transactional qoldiq, to‘lov, fizik topshirish, yakunlash; qayta urinishlar ikki marta yozmaydi. |
| D21 | `database/sales_state_test.go`: pause uchun server preview, checkout, yangi so‘rov va staff order bloklanadi; amaldagi chat/receipt review/cash/handover/completion/refund davom etadi. `tests/sales-state.spec.ts`: 360 va desktop do‘kon yopilishi haqida aniq xabar. |

## UI/UX tuzatish

Individual taklif hali qabul qilinmaganida “kelishilgan” deb ko‘rsatilmaydi:
narx, mahsulot va tayyor bo‘lish muddati taklif sifatida ajratildi. Versiya
texnik `v1/v2` o‘rniga “1-taklif/2-taklif” (RU: “Предложение 1/2”).
Olib ketishda keraksiz yetkazish summasi yo‘q, yetkazishda telefon kimga
tegishli ekanligi alohida va yetkazish haqi hisobda ko‘rinadi. Eskirgan
taklifni qabul qilish yangi shartlarni ko‘rgani aniq tasdiqlanmaguncha blok.
Narx va rozilikni server tekshirishi o‘zgarmadi.

Loader testi ikki yetkazilgan font formatini (WOFF/WOFF2) bloklaydi,
aks holda font fallback matn o‘lchamini o‘zgartiradi. Chek qayta yuborish
testi amaldagi o‘qilishi oson “1 soat 0 daq” formatini va 59:59 ga
o‘tishini tekshiradi; moliyaviy muddatlar o‘zgartirilmagan.

## Qayta ishlatish

```sh
# Faqat disposable PostgreSQL klasteri.
go test -race -count=1 -v ./database -run '^TestRuntimeGrants$/^(clothing|confectionery|furniture)$/^(login|organization|store|multistore|bot_owner|sales_state|scenario)$'
pnpm exec tsc --noEmit
make web
pnpm exec playwright test -c tests/playwright.config.ts --workers=2
pnpm exec playwright test -c tests/playwright.config.ts tests/order.spec.ts tests/store-setup.spec.ts --grep 'P7 setup|P7 buyer|buyer quote link shows' --workers=1
```

Haqiqiy telefon, bot provayderi va sotuvchilar bilan pilot alohida gate.

### PostgreSQL natijasi

Uch konfiguratsiyada yuqoridagi maqsadli real API/DB regressiya yakunlandi:
PASS (346.516 s), har birida `bot_owner` (D20/B12), `sales_state` (D21)
va o‘zining `scenario` si PASS. Birinchi to‘liq DB regressiya browserlar
bilan parallel ishlaganda Go'ning 10 daqiqalik umumiy test muddatiga
yetdi (confectionery/checkout/orders10k); bu DB testining yakunlangan
yoki muvaffaqiyatli ekanini anglatmaydi. Keng regressiya alohida 30 daqiqa
mahalliy limit bilan qayta ishga tushirildi; yakuniy dalil P7 KHA-163
va umumiy chiqarish tekshiruviga tegishli. Testning biznes qoidasi yoki
CI tekshiruvi o‘chirilmadi.

### Browser regressiyasi

Integratsiya asosida dastlabki to‘liq Chromium suite: 529 testdan
521 PASS, 8 muvaffaqiyatsiz (14.9 min). Ikki test eski kutuvga bog‘liq
(font fallback va 60:00 formati); to‘rtta uzun test yuklama ostida
muddatga yetgan (uch workspace marshrut matritsasi, bitta Vite UI-kit);
ikki browser target ishlayotgan paytda qulagan (logout va rasm yuklash).
Yakuniy kod qayta build qilingach, shu 8 testning hammasi bittadan workerda
qayta ishga tushirildi: **8/8 PASS (1.3 min)**. Workspace matritsasiga
60 soniya umumiy muddat berildi, individual assertion o‘zgarmadi.
Alohida sinovlar haqiqiy nosozlikni yashirmaydi; umumiy release CI
yakunida to‘liq qayta o‘tkaziladi.

UI status xabarlari semantik `output` bilan ifodalanadi; o‘zgarmas tarix
qatorlari uchun mas’ul linter istisnosi faqat shu ikki kalitga tegishli.
Repo lint (179 fayl), format (176 fayl), TypeScript va to‘liq web build
o‘tdi.

Yakuniy aynan build qilingan kodda qo‘shimcha 26 P7 va ta’sirlangan UI
sinovlari: **26/26 PASS (1.3 min)**; sozlash, to‘g‘ridan-to‘g‘ri buyurtma,
UZ/RU taklif tasdig‘i, avans, olib ketish, qaytarish va ishlab chiqarish.
