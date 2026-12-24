# B17 · P0 topshirish hisoboti

2026-12-20 · main `60c7d793e1270efb94695f8b5034ac5d4084a7f7`

**Qaror — production chiqarilishi to‘xtatilsin.** B17 bo‘yicha sinovdan
o‘tgan oqimlarda tenantlar aralashuvi, pul yoki qoldiq tafovuti va boshqa
jiddiy xato aniqlanmadi. Bu xulosa quyidagi mahalliy sinovlar bilan
cheklangan. 50 so‘rov/s da uch operatsiya §7.1 maqsadidan sekin.
To‘liq staging va xaridor oqimi tasdiqlanmaguncha relizni ochmang.

## P0 dalillari

2026-12-20 kuni jamlangan natijalar. Har satrda avvalgi sinovning
commit va PR raqami berilgan. Ular hisobot commitida qayta o‘lchanmagan.

| Sinov | Muhit va manba | Kuzatilgan natija |
|---|---|---|
| T01, T10 | PostgreSQL [#56](https://github.com/khafiy-labs/tezroq-app/pull/56) 2a4b3c74 | Begona ro‘yxat, detal, tahrir, fayl, eksport va worker ajratilgan. Dashboard 403. Huquq bekor qilinganda ochiq sessiyada o‘qish va yozish darhol rad etildi. |
| T02, T03 | PostgreSQL 17 [#57](https://github.com/khafiy-labs/tezroq-app/pull/57) 7b30c4f2 | 50 parallel so‘rovdan 1 buyurtma. 20 takrorda bitta ID, o‘zgargan so‘rovda cart.ErrConflict. |
| T04, T05, T06, T08, T09 | PostgreSQL 17 #57 7b30c4f2 | Callback, parallel refund, snapshot, chegirma va kasr hisoblari o‘tdi. 1000 qadamda balans mos. |
| T07 | PostgreSQL va test adapteri [#59](https://github.com/khafiy-labs/tezroq-app/pull/59) 6b5c5a81 | 373 ms ichida 1 hodisa, 2 ish bajarildi, 0 qoldi, 1 kvitansiya. Telegram 503 dan keyin 200 bilan tiklandi. |
| T12 | [Mahalliy WAL mashqi](../tests/restore.sh) [#62](https://github.com/khafiy-labs/tezroq-app/pull/62) dc025bbb | 5000 buyurtma. RPO 4,455 s ≤ 900 s, RTO 4,231 s ≤ 7200 s. Nazorat buyurtmasi, jurnal, qoldiq, fayl va test provayderi mos, dubl yo‘q. |
| Signallar | promtool [#63](https://github.com/khafiy-labs/tezroq-app/pull/63) 1d1612d3 | 6 qoida o‘tdi. Tashqi exporter va jonli xabar tasdiqlanmagan. |
| Migratsiya va qaytish | [Docker, PostgreSQL 17](rehearsal.md) 11554b47 → 322779f5 → 11554b47 | Kengaygan sxemada ikkala versiya ishladi. DB sinovlari 26,690 va 25,759 s. |

### Yuklama

[PR #61](https://github.com/khafiy-labs/tezroq-app/pull/61) d3360876 ·
`sh tests/load/run.sh` · mahalliy Docker, konteynerga 1 CPU va 1 GiB,
k6 48 VU, har bosqich 30 s. [v1](../tests/load/v1.sql) — 10 do‘kon,
10 ming mahsulot, 30 ming variant, 50 ming buyurtma. Migratsiya
indekslari, jumladan product_list va product_status ishlatilgan.

| So‘rov/s | Xato | p95 / p99 ms | DB pool jami kutish |
|---|---|---|---|
| 20 | 0/601 | 66,41 / 129,63 | 79 ms |
| 50 | 0/1501 | 141,39 / 452 | 3821 ms |

Invariant buzilishi, deadlock, tashlangan iteratsiya va yakuniy outbox
qoldig‘i 0. 50 so‘rov/s da p95 (ms) katalog 95, qidiruv 90, qoldiq 98.
Checkout 393 > 300, dashboard 306 > 300, oddiy API 144 > 100.
KHA-95 da sekin SQL va pool kutishini tekshirib, §7.1 to‘liq
100/200 profilini alohida k6 bilan, sovuq va issiq keshda takrorlang.
Mahalliy adapterlar va qisqa profil staging quvvatini tasdiqlamaydi.

## Sxema va API

[ADR-001](adr/ADR-001.md) bo‘yicha Platform tashkilot, do‘kon va
ruxsatlarni, Commerce katalog, buyurtma va to‘lovni boshqaradi.
Quyida [migratsiyalar](../database/migrations) asosidagi asosiy aloqalar.
Tenant chegarasi organization_id, do‘kon doirasi store_id bilan tekshiriladi.

```mermaid
erDiagram
    organizations ||--o{ stores : owns
    stores ||--o{ branches : operates
    stores ||--o{ products : lists
    products ||--o{ variants : offers
    stores ||--o{ orders : receives
    orders ||--o{ order_history : records
    orders ||--o{ payments : collects
```

[Health](../contracts/openapi/health.yaml) uchun lokal API misoli.
Liveness 200, readiness PostgreSQL javob bersa 200, aks holda 503.

```sh
curl -i "$API/health/live"
curl -i "$API/health/ready"
```

[Sotuvchi](../contracts/openapi/stores.yaml) sessiyasi bilan brauzerda
`GET /api/v1/stores/{store_id}/effective-config` orqali
[amaldagi sozlama](../internal/platform/store/config.go)ni o‘qing.
store_id o‘rniga ruxsatli do‘kon UUID sini qo‘ying.

## §9.3 bo‘yicha topshirish va ochiq bandlar

1. [README](../README.md) va [Makefile](../Makefile) — make bootstrap,
   make up, make seed, make verify. Toza muhitda to‘liq qabul CI orqali.
2. ER va modul egaligi yuqorida. OpenAPI qisman tayyor. B17A da savdo
   HTTP oqimi, T03 uchun 409 va KHA-92 webhook yuklamasi tekshirilsin.
3. [DB regressiyasi](../database) va T01–T10 dalillari mavjud.
   Har bir qoida, permission va migratsiyaning to‘liq qamrovi
   tasdiqlanmagan. SSE izolyatsiyasi KHA-88 da ochiq.
   Mini App: test bot va qurilma sinovi kutilmoqda (B16).
4. [Demo seed](../database/seed/multistore.sql) va test adapterlari bor.
   Uch biznes uchun alohida seedlar P1 da topshiriladi.
5. O‘lchovlar yuqorida. KHA-95 da staging tiklash, migratsiya,
   eski image’ga qaytish va to‘liq HTTP oqimi dalillari kerak.
6. [Incident yo‘riqnomasi](incidents.md) va [qaytish mashqi](rehearsal.md)
   mavjud. To‘lov/refund tafovuti, tiqilgan ish va muddati o‘tgan bron
   bo‘yicha alohida tartiblar to‘liqligi tasdiqlanmagan.
7. Haqiqiy to‘lov yopiq. Merchant modeli, provider shartlari, fiskal
   jarayon, saqlash joyi va muddatlari bo‘yicha alohida tasdiq kerak.
8. B18 yakunida ishlaydigan va rejalangan mexanizmlar hamda texnik
   qarz ro‘yxati bilan qarorni yangilang.

## P1 · B18 uchun alohida sinovlar

Hali bajarilmagan. T11 — parallel slotlarda limit va eski taklifga 409.
[§8](core.md) bo‘yicha A kiyimda bron tugashi va qayta sotuv,
B qandolatda quvvat, avans va ikki to‘lov, C mebelda taklif versiyasi,
takroriy tasdiq, yopiq rasm va yakuniy qarz tekshiriladi.

## B18 · KHA-76 · 2026-12-20

Asos — main `a619af2a7ba1777bf0965e94324ba116b3b810c1` va KHA-76 sinov
o‘zgarishlari. Mahalliy PostgreSQL 17 da `TEST_DATABASE_URL` alohida
klasterga yo‘naltirildi. `go test -count=1 -v ./database` 74,702 s da o‘tdi.
Har satr alohida bazada B17 tekshiruvlarini umumiy test do‘konlarida
bajaradi, keyin shu bazada §8 ssenariysini bajaradi. Masalan, faqat
mebel uchun `go test -count=1 -v ./database -run '^TestRuntimeGrants$/^furniture$'`.

| Shablon v1 | B17 va §8 | T07 tiklanishi | Tekshirilgan natija (so‘m) |
| --- | --- | --- | --- |
| clothing | o‘tdi, 24,29 s | 156 ms | Qora M uchun bitta bron, 15 daqiqadan so‘ng bo‘shadi. Olib ketilgach qoldiq va bron 0, tushum 249 000. |
| confectionery | o‘tdi, 21,71 s | 161 ms | 8 + 2 kg dan so‘ng ortiqcha 1 kg rad etildi. 225 000 avans, bitta savdo, ikki to‘lov, jami 450 000. |
| furniture | o‘tdi, 21,25 s | 142 ms | Eski taklif 409, ikki qabuldan bitta buyurtma. 1 350 000 avansdan so‘ng ishlab chiqarish, 3 150 000 qoldiq to‘landi. Yopiq rasmga kirish tekshirildi. |

Har safar T07 da ikki ish tugadi, bitta kvitansiya yozildi, navbat
bo‘shadi. T11 slot poygasi umumiy ombor sinovida, eskirgan taklif esa
mebel ssenariysida tekshirildi. Har do‘konda birinchi sozlama versiyasi
yaratildi. Boshqa do‘konlarning barcha saqlangan versiyalari oldin va
keyin bir xil. Mebel uchun boshlang‘ich PATCH takrori 409 qaytardi.

### Modul chegarasi va qolgan ishlar

[ADR-001](adr/ADR-001.md) amal qiladi. Shablon nomlari va demo qiymatlar
`internal/industries` ichida qoladi. Testlar `industries.New` orqali
sozlamalarni oladi, do‘konga `expected_version=0` bilan yozadi va modul
parametrlarini mos adapterga uzatadi. Yadroga soha sharti qo‘shilmadi.
`TestCoreBoundaries` endi yadrodan shablon paketiga bevosita importni ham
rad etadi. Ishlaydigan yo‘llar yuqoridagi uch minimal ssenariy bilan cheklangan.

- Testlarda do‘kon va sessiya tayyorlanadi. Mebel uchun dastlabki
  sozlamasiz Yunusobod do‘koni ishlatiladi. Shablon tanlashdan boshlab
  to‘liq brauzer oqimi va barcha modul parametrlarini saqlash ochiq.
- Murakkab komplektlar, davriy buyurtmalar, haqiqiy to‘lov va kuryer
  provayderlari P2 rejasida qoladi.
- Mahalliy k6 va T12 umumiy sintetik ma’lumotdan foydalanadi. Har soha
  uchun alohida staging yuklamasi, media omborini tiklash va avvalgi
  image bilan moslikni tekshirish kerak. Production qarori o‘zgarmadi.

### KHA-76 · 2026-12-21 · umumiy B17 sinovlari

Avvalgi T12 tiklash sinovlari (`bash tests/restore.sh`) uch marta o‘tdi.
RPO/RTO millisekundlarda 5533/6231, 7214/5527 va 6065/5695.

`sh tests/load/run.sh` yuqoridagi 10 do‘konli v1 profilida ishladi.
Konteyner yoki bloklanish namunasi olinmasa ogohlantirish chiqadi.
k6 chiqish kodi va SQL invariantlari majburiy. Birinchi sinovda 50/s da
48 VU band bo‘lib, 34 iteratsiya tashlandi (kod 99, p99 2,24 s).
Chegaralar o‘zgartirilmasdan keyingi uch sinovda SQL tekshiruvlari o‘tdi,
HTTP xatolari va tashlangan iteratsiyalar 0 bo‘ldi.

| Takror | 20/s so‘rovlar | 50/s so‘rovlar | 50/s workload p95 / p99 |
| --- | --- | --- | --- |
| 1 | 602 | 1502 | 356,61 ms / 1,07 s |
| 2 | 602 | 1502 | 68,8 ms / 162,15 ms |
| 3 | 602 | 1501 | 47,85 ms / 93,41 ms |

Kechikish o‘zgaruvchan. §7.1 staging ko‘rsatkichlari tasdiqlanmadi.

### KHA-108 · 2026-12-24 · haqiqiy API yuklamasi

Yuqoridagi KHA-42 va KHA-76 natijalari soxta adapterdan olingan. Endi
`tests/load/run.sh` haqiqiy `api` binarini HTTP orqali sinaydi. Trafik
ulushlari §7.1 bo‘yicha. Fixture — [v1](../tests/load/v1.sql) va
[v2](../tests/load/v2.sql), 10 do‘kon. Server production bilan umumiy,
shuning uchun faqat 55 soniyalik profil ishladi.

| Har konteyner | So‘rov/s | Kutilmagan xato | Tashlangan | Barqaror davr p95, ms |
| --- | --- | --- | --- | --- |
| 1 CPU, 1 GiB | 20/40 | 0% | 0 | katalog 126, qidiruv 114, qoldiq 398, oddiy 99, checkout 341, dashboard 512, webhook 129 |
| 1 CPU, 1 GiB | 40/80 | 8,8% | 0 | katalog 300, qidiruv 267, qoldiq 494, oddiy 212, checkout 1379, dashboard 1525, webhook 430 |
| 2 CPU, 2 GiB | 100/200 | 10,7% | 381 | katalog 62, qidiruv 52, qoldiq 113, oddiy 43, checkout 166, dashboard 318, webhook 66 |

Kutilmagan xatolar — katalog cheklovining 429 javobi va dashboardning 500
javobi. 2 CPU bilan 100/s barqaror davrda xato bo‘lmadi. 200/s da PostgreSQL
2 CPU ni to‘liq band qildi. Qoldiq, jurnal va buyurtma invariantlari mos.

PostgreSQL vaqtining eng katta qismini dashboard hisoboti (yuklamasiz bitta
chaqiruv taxminan 110 ms, 7800 blok) va `inventory?all=true` ro‘yxati (20 ms,
1500 blok) oladi. §7.1 maqsadlari tasdiqlanmadi. To‘liq profil:

```sh
PROFILE=full STORES=100 LOAD_CPUS=4 LOAD_MEMORY=8g sh tests/load/run.sh
```

Uni production serverida ishga tushirmang. Alohida k6 mashinasi uchun
`k6 run -e PROFILE=full -e STORES=100 -e BASE_URL=<staging> tests/load/profile.js`.

## B16 · KHA-17 · 2026-12-22 · havoladan buyurtma tasdig‘igacha

Mini App buyurtmani [xaridor API](../contracts/openapi/buyer.yaml)si orqali
beradi. Sotuvchi uni admin panelda tasdiqlaydi, xaridor holatni tarixda ko‘radi.
Brauzer oqimi `tests/order.spec.ts` da API o‘rnini bosuvchi javoblar bilan,
API oqimi `database/buyer_test.go` da PostgreSQL bilan tekshiriladi.

Vitrina faqat Telegramda ishlaydi. Brauzerda «Telegramda oching» sahifasi chiqadi.
Bu cheklov faqat interfeysda. Ommaviy `/api/v1/shop/` manzillari ochiq qoladi.

| Qurilma sinovi | Holat |
| --- | --- |
| Android, Telegram ilovasi | **Bajarilmagan** |
| iOS, Telegram ilovasi | **Bajarilmagan** |

Sinov uchun BotFather test boti, Mini App ulangan HTTPS staging va ikki
telefon kerak. Har telefonda quyidagilarni bajaring va natijani shu yerga yozing.

1. `https://t.me/<bot>/<app>?startapp=<do‘kon>_<mahsulot UUID>` havolasini
   Telegram chatidan oching. Variantlar sahifasi ochilishi kerak.
2. Variantni savatga qo‘shing, ism va telefonni yozing, «Buyurtma berish»ni
   ikki marta tez bosing. Admin panelda bitta buyurtma ko‘rinishi kerak.
3. Admin panelda 15 daqiqa ichida «Tasdiqlash»ni bosing.
4. Mini Appda «Buyurtmalarim»ni oching. Holat «Tasdiqlandi» bo‘lishi kerak.
5. Ilovani yopib, havolani qayta oching. Tarix saqlangan bo‘lishi kerak.

Ochiq bandlar:

- To‘lanmagan buyurtma broni 15 daqiqada tugaydi ([§8.A](core.md)). Undan
  keyin tasdiqlash 409 qaytaradi.
- `stores.delivery_rates` ni o‘zgartiradigan ekran yo‘q. U bo‘sh do‘konda
  xaridor faqat olib ketishni tanlaydi.
- Admin panelda to‘lov va topshirishni yozish ekrani yo‘q.
- Telegram Web tekshirilmagan.
