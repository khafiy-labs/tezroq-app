# Tezroq Core — ishlab chiqish uchun texnik topshiriq

**Versiya 1.0 · 19-dekabr 2026 · Rejalashtirilgan tizim**

**Maqsad** — bir nechta mustaqil sotuvchi bir platformada ishlaydigan, mahsulotdan to‘lov va yetkazishgacha bo‘lgan jarayonni boshqaradigan savdo yadrosini yaratish. Yangi biznes turi mavjud imkoniyatlarni sozlash orqali qo‘shiladi. Yangi biznes qoidasi kerak bo‘lsa, u alohida modulda yoziladi.

**Birinchi ishlaydigan natija** — egasi do‘kon ochadi, mahsulot joylaydi, xaridor Telegram Mini App orqali buyurtma beradi, sotuvchi avansni qayd qiladi, buyurtmani topshiradi va hisobni tekshiradi. Boshqa do‘kon bu yozuvlarni ko‘ra olmaydi.

**Hujjatdan foydalanish** — avval 1–4-bo‘limlardagi umumiy qoidalarni o‘qing. 5-bo‘limdagi B01–B18 bandlarini ishlar ro‘yxatiga aylantiring. Har bosqich yakunida ko‘rsatilgan test va dalillarni saqlang. 6–9-bo‘limlar API, sinov va chiqarish uchun umumiy mezonlarni belgilaydi.

## 1. Chegara va ustuvorlik

| Daraja | Natija | Qamrov |
|---|---|---|
| P0 · Yadro | B01–B17 | Platforma, admin va xaridor interfeysi, savdo, hisob, konfiguratsiya, fon ishlari, tiklash va testlar |
| P1 · Moslashuv sinovi | B18 | Uchta namunaviy konfiguratsiya, minimal kalendar, individual narx, ishlab chiqarish va avans bilan tekshiruv |
| P2 · Keyingi relizlar | Alohida topshiriqlar | To‘liq soha paketlari, murakkab komplektlar, davriy buyurtmalar, AI, Instagram, real kuryer va to‘lov provayderlari, kengaytirilgan marketing |

P0 da qo‘lda tasdiqlanadigan naqd va bank to‘lovi, sinov provayderi hamda takroriy callback testi ishlaydi. Haqiqiy pul yechish, fiskal chek, soliq hisoboti va tijoriy tarif narxlari bu relizga kirmaydi. Sotuvchining mijozdan olgan puli va Tezroq obunasi alohida hisoblanadi.

Dastlabki qarorlar — alohida Git monorepo, bitta PostgreSQL klasteri, umumiy Telegram bot va ixtiyoriy do‘kon boti ([bots.md](bots.md)), UZS, uz-Latn va ru, do‘kon uchun standart vaqt zonasi `Asia/Tashkent`. Valyuta, til va vaqt zonasi konfiguratsiyada saqlanadi. Bu qiymatlar va quyidagi ishlash ko‘rsatkichlari loyiha taklifidir. Ular sinov natijasi hisoblanmaydi.

## 2. Arxitektura va texnologiyalar

| Qism | Tanlov | Mas’uliyat |
|---|---|---|
| API | Go, net/http, Chi | REST, so‘rov konteksti, ruxsatlar, tranzaksiya chegarasi |
| Ma’lumotlar | PostgreSQL, pgx, sqlc, Goose | SQL, tiplangan interfeyslar, migratsiyalar, cheklovlar |
| Fon ishlari | River, PostgreSQL, transactional outbox | Bildirishnoma, bron muddati, eksport, qayta urinish |
| Kesh | Redis, zarurat o‘lchangach | Ommaviy katalog keshi, vaqtinchalik limitlar |
| Kontrakt | OpenAPI 3.1, generatsiya qilingan TypeScript client | API va frontend mosligi |
| Interfeys | React, TypeScript strict, Vite, TanStack Router/Query/Table/Virtual | Sotuvchi admini va xaridor Mini App |
| UI | Tailwind CSS v4, Base UI (shadcn/ui uslubida), class-variance-authority, React Hook Form, Zod | Komponentlar, formalar, validatsiya. Ranglar va o‘lchamlar faqat `packages/design-tokens/tokens.json` dan |
| Lokal holat | Zustand | Faqat bir nechta ekran ulashadigan vaqtinchalik UI holati |
| Fayllar | S3-compatible storage | Mahsulot rasmlari, yopiq buyurtma fayllari |
| Operatsiyalar | Docker Compose, Caddy, GitHub Actions | HTTPS, build, migratsiya, chiqarish |
| Kuzatuv | OpenTelemetry, Prometheus, Grafana, Sentry | Metrika, trace va shaxsiy ma’lumotsiz xatolar |
| Testlar | Go test, haqiqiy PostgreSQL, Vitest, Playwright, k6 | Modul, integratsiya, E2E va yuklama |

B01 da mos barqaror versiyalarni tanlab, Go modullari, pnpm lockfile va konteyner image digestlarini mahkamlang. Versiya yangilanishi alohida PR bilan tekshirilsin.

### 2.1. Modul chegaralari

| Qatlam | Egasi bo‘lgan mantiq | Ruxsat etilgan bog‘liqlik |
|---|---|---|
| Platform | Identity, tashkilot, do‘kon, rol, tarif, fayl, hodisa | Umumiy texnik kutubxonalar |
| Commerce | Katalog, narx, ombor, savatcha, buyurtma, moliya, mijoz | Platform interfeyslari |
| Modules | Kalendar, narx taklifi, avans siyosati, ishlab chiqarish | Commerce va Platform ochiq interfeyslari |
| Industries | Kiyim, qandolat, mebel shablonlari | Versiyalangan konfiguratsiya va modul ro‘yxati |
| Integrations | Telegram, to‘lov, S3, kuryer adapterlari | Tegishli modul e’lon qilgan interfeyslar |

Bitta modulli monolitdan `api` va `worker` binarlari yig‘iladi. Har bir modul o‘z jadvaliga yozadi. Boshqa moduldagi amallar ochiq Go interfeysi orqali bajariladi. Bitta biznes amali uchun umumiy pgx tranzaksiyasi uzatiladi. Hisobotlarda faqat o‘qishga mo‘ljallangan view ishlatilishi mumkin. Import sikllari va yadro ichidagi `if industry == "bakery"` kabi shartlar CI tekshiruvidan o‘tmasin.

### 2.2. Repository

| Yo‘l | Tarkib |
|---|---|
| `apps/api`, `apps/worker` | Ishga tushirish, dependency wiring, graceful shutdown |
| `apps/admin`, `apps/storefront`, `apps/platform` | Alohida Vite buildlar |
| `internal/platform`, `internal/commerce` | Modul ichida domain, application, postgres, http paketlari zaruratga qarab |
| `internal/modules`, `internal/industries` | Savdo qoidalari va shablonlar |
| `internal/integrations` | Tashqi xizmat adapterlari va test dublari |
| `packages/ui`, `packages/forms`, `packages/i18n`, `packages/design-tokens` | Umumiy frontend kutubxonalari |
| `contracts/openapi`, `packages/api-client` | Manba kontrakt va avtomatik hosil bo‘ladigan kod |
| `database/migrations`, `database/queries` | Tartiblangan SQL va sqlc |
| `infra`, `tests`, `docs/adr`, `docs/runbooks` | Deploy, test ssenariylari, qarorlar va tiklash yo‘riqnomalari |

Super-admin paneli `apps/platform` da ([yo‘riqnoma](platform.md)). Marketing sayti keyin alohida ilova sifatida qo‘shiladi. Admin va xaridor bundle’lariga boshqa ilovaning xususiy ekranlari kiritilmasin.

## 3. Ma’lumotlar modeli va o‘zgarmas qoidalar

### 3.1. Egalik va izolyatsiya

Tashkilot ma’lumotlarni ajratishning asosiy chegarasi. Ma’lumotlar modeli bitta egada bir nechta tashkilot, tashkilotda bir nechta do‘kon, do‘konda filiallar va omborlar bo‘lishiga yo‘l qo‘yadi. V1 da esa har bir hisob bitta do‘kon egasi bo‘la oladi (`max_owned_stores = 1`), boshqa do‘kondagi xodimlik bu limitga kirmaydi. Foydalanuvchi global, uning huquqi a’zolik bilan chegaralanadi. Xaridor profili tashkilot ichida yuritiladi. Filial xodimi faqat o‘ziga ruxsat berilgan resurslarni ko‘radi.

- Identifikatorlar UUID, vaqt `timestamptz` va UTC, biznes sanasi do‘kon vaqt zonasida. API vaqtni ISO 8601 bilan beradi.
- Tenantga tegishli jadvalda `organization_id NOT NULL`, do‘konga tegishli jadvalda `store_id` ham bo‘ladi. Tegishli noyob indeks va tashqi kalitlar shu chegarani qamrab oladi. Masalan, order_items dan orders ga `(organization_id, store_id, order_id)` bo‘yicha havola.
- Server sessiya va a’zolikdan ruxsatni aniqlaydi. URL yoki body ichidagi ID yolg‘iz o‘zi vakolat bermaydi. Har tranzaksiyada lokal tenant konteksti o‘rnatiladi. Kontekstsiz tenant ma’lumoti ochilmaydi. Connection pool orqali kontekst sizib chiqmasin.
- Tenant jadvallarida RLS va FORCE ROW LEVEL SECURITY, alohida migratsiya egasi, runtime rolda superuser va BYPASSRLS yo‘q. Global identity va navbat uchun tor doiradagi alohida huquqlar. Worker tenantni hodisaning saqlangan yozuvidan tekshiradi.
- Kesh, eksport, fayl, SSE oqimi va fon vazifalari ham bir xil chegaraga rioya qiladi. Ommaviy katalog faqat e’lon qilingan maydonlarni qaytaradi.

### 3.2. Minimal jadvallar va cheklovlar

| Modul | Jadvallar | Muhim invariant |
|---|---|---|
| Kirish | users, identities, sessions, invitations | Provider va external_id jufti yagona, taklif bir martalik |
| Biznes | organizations, stores, branches, warehouses, memberships, role_bindings | Bir do‘kon boshqa tashkilot filialini ishlata olmaydi |
| Huquq | roles, permissions, role_permissions, member_scopes | Oxirgi faol egani olib tashlab bo‘lmaydi |
| Sozlama | settings_versions, sales_policies, sales_states, store_panels, store_setups, opening_drafts, feature_flags, plans, entitlements, quota_usage | Versiya nazorati, limit atomar tekshiriladi. Faollashtirilgan savdo siyosati o‘zgarmaydi |
| Infratuzilma | media, audit_log, outbox, inbox, idempotency_keys, deliveries_log | Har consumer va event jufti yagona |
| Katalog | categories, starter_categories, products, variants, attributes, option_values, product_media | Do‘konda SKU yagona, option kombinatsiyasi takrorlanmaydi |
| Narx | price_versions, discounts, custom_field_schemas | Valyuta va amaldagi versiya aniq |
| Ombor | stock_balances, stock_movements, reservations, reservation_items | Ombor va variant juftiga bitta qoldiq |
| Mijoz | customers, customer_channels, addresses, consents | Boshqa tashkilot profillari avtomatik birlashtirilmaydi |
| Sotuv | carts, cart_items, orders, order_items, order_history, fulfillments | Do‘konda order_number yagona, tarix saqlanadi |
| Moliya | payments, payment_events, refunds, journal_entries, journal_lines, expenses | Har moliyaviy manba uchun yagona yozuv, debet va kredit teng |
| Kengaytma | capacity_slots, slot_holds, quotes, quote_versions, production_tasks | Slot limiti, taklif versiyasi, bog‘langan buyurtma |

Har migratsiya bilan ustunlar tavsifi, FK, CHECK, noyob indeks, RLS policy va test qo‘shiladi. Asosiy ro‘yxatlar uchun `(organization_id, store_id, created_at DESC, id DESC)` indeksi va tez-tez so‘raladigan holatlarga mos indekslar EXPLAIN orqali tekshiriladi. Pul, qoldiq va statuslar JSONB ichida yashirilmasin. JSONB versiyalangan forma, sozlama va tarixiy nusxalar uchun ishlatiladi.

### 3.3. Savdo va pul hisoblari

- Har sotiladigan birlikda variant ID bor. Oddiy mahsulotga bitta yashirin standart variant yaratiladi.
- Pul eng kichik birlikda `BIGINT`. UZS uchun 1 so‘m = 100 tiyin. API pulni `{"amount_minor":"12500000","currency":"UZS"}` shaklida uzatadi. UI 125 000 so‘m ko‘rsatadi. Miqdor `NUMERIC(20,6)`, API’da o‘nlik satr. Go hisobida aniq decimal yoki butun son ishlatiladi.
- Hisoblash tartibi — tanlangan birlik narxi va birlikka qo‘shimchalar yig‘indisi × miqdor, so‘ng satr uchun bir martalik qo‘shimcha, satr chegirmasi, buyurtma chegirmasi, yetkazish. Har satr yarimdan yuqoriga yaxlitlanadi. Umumiy chegirma mutanosib taqsimlanadi, qoldiq eng katta kasr ulushiga, teng bo‘lsa ID tartibida beriladi.
- V1 da bitta buyurtma bitta valyutada. Manfiy narx, nol miqdor, mos kelmagan birlik, limitdan yuqori chegirma rad qilinadi. Avans yakuniy summadan kelishilgan foizda hisoblanadi. Narx va chegirma serverda qayta hisoblanadi.
- Jismoniy qoldiq ≥ bron ≥ 0. Sotiladigan miqdor = jismoniy qoldiq − faol bron. Savatchaga qo‘shish bron yaratmaydi. Tasdiqlangan bron topshirishgacha saqlanadi. Topshirilganda jismoniy qoldiq va bron bir tranzaksiyada kamayadi.
- Buyurtma summasi, real tushum, avans, qaytarilgan pul va tan olingan savdo alohida yuritiladi. V1 da savdo topshirilganda hisobga olinadi. Tannarx yetishmasa, foyda taxminiy deb ko‘rsatiladi.

## 4. Konfiguratsiya va savdo mexanizmlari

Ustuvorlik pastdan yuqoriga — tizim standarti → biznes shablonidan olingan boshlang‘ich qiymat → do‘kon → kategoriya → mahsulot → variant uchun ruxsat etilgan maydonlar. Yo‘q qiymat meros oladi, `false` aniq o‘chiradi. Tarif chegarasi, do‘kon tomonidan taqiqlangan funksiya va xodim huquqini pastki qatlam o‘zgartira olmaydi.

| Kalit | Zarur parametr | Qoidasi |
|---|---|---|
| stock | warehouse_id, birlik | Qoldiq yetmasa bron rad etiladi |
| variants | option va qiymatlar | Faqat mavjud va faol kombinatsiya sotiladi. Sotuvdan olingan variantning qoldig‘i va buyurtmalari saqlanadi |
| made_to_order | preparation_duration | Tayyorlash sanasi hisoblanadi |
| scheduled | timezone, slot, capacity_unit | Bo‘sh joy tranzaksiyada qayta tekshiriladi |
| quotation | valid_until, version | Faqat amaldagi qabul qilingan taklifdan checkout |
| bundle | tarkib va miqdorlar | Sikl taqiqlanadi, barcha qismlar birgalikda bron qilinadi |
| recurring | interval, keyingi sana | Har davrga bitta buyurtma, avtomatik pul yechish yo‘q |
| customization | field_schema_version | Tip, majburiylik, diapazon va fayl egaligi serverda tekshiriladi |
| reservation | ttl, resource_type | Qoldiq yoki slot kerak, muddati o‘tgan bron qayta faollashmaydi |
| prepayment | foiz yoki aniq summa | Ikkalasidan bittasi, yakuniy narxdan oshmaydi. Faol savdo siyosati bo‘lsa, avans siyosat qoidasidan olinadi |

Har modul ID, versiya, bog‘liqliklar, konfiguratsiya sxemasi, validatsiya, ruxsatlar, menyu va hodisalar ro‘yxatini beradi. Faol bo‘lmagan yoki hali yozilmagan modul so‘rovi aniq xato qaytaradi. P2 funksiyalarini ishlayotgandek ko‘rsatish taqiqlanadi. Sozlama o‘chirilsa, yangi sotuvlarda yashiriladi, avvalgi majburiyatlar eski versiya bo‘yicha bajariladi.

## 5. Ishlab chiqish tartibi

Har bir bandda ishlar va qabul testi berilgan. `Bog‘liq` bandlar tugagach ishni boshlash mumkin. Har bosqichda test natijasi, tegishli migratsiya, kontrakt va foydalanish misoli PRga biriktiriladi.

### B01. Repository va ish muhiti

**Bog‘liq** — yo‘q.

- [ ] Monorepo, Go module, pnpm workspace, TypeScript strict, lint, format va umumiy Makefile yarating. `.env.example` faqat namuna qiymatlarini saqlasin.
- [ ] Compose orqali API, worker, PostgreSQL va lokal S3 test xizmatini ko‘taring. Redis alohida profilda. `/health/live` va `/health/ready` kiriting.
- [ ] CI’da lint, typecheck, build, test, dependency tekshiruvi va generatsiya qilingan kod farqini tekshiring. ADR-001 da modul chegaralarini yozing.

**Qabul** — bo‘sh muhitda `make bootstrap && make up && make verify` ishlaydi. DB o‘chirilsa readiness 503, liveness 200 qaytaradi. Maxfiy kalit Git va image ichiga tushmaydi.

### B02. PostgreSQL va tranzaksiyalar

**Bog‘liq** — B01.

- [ ] Goose migratsiyalari, sqlc konfiguratsiyasi, pgx pool, query timeout, graceful shutdown va `WithinTx` yordamchisini yarating.
- [ ] Migratsiya egasi, API va worker rollarini ajrating. Cheklangan ulanish budjetini replika soniga ko‘ra hisoblang. Uzoq tranzaksiyada tashqi HTTP chaqiruvi bo‘lmasin.
- [ ] Deadlock yoki serialization xatosida faqat qayta bajarish xavfsiz bo‘lgan butun tranzaksiyani cheklangan urinish bilan takrorlang.

**Qabul** — bo‘sh DB va avvalgi sxema nusxasidan yuqoriga migratsiya ishlaydi. Tranzaksiya o‘rtasidagi sun’iy xatodan so‘ng qisman yozuv qolmaydi. Testlar haqiqiy PostgreSQL’da o‘tadi.

### B03. Kirish va sessiyalar

**Bog‘liq** — B02.

- [ ] Sotuvchi uchun email orqali bir martalik kirish havolasi, Google va Telegram orqali kirish (OpenID Connect, PKCE), Telegram xaridori uchun serverda tekshirilgan initData oqimini yarating. Lokal email adapteri va ishlab chiqarish uchun SMTP konfiguratsiyasini ajrating.
- [ ] Bir martalik tokenni xeshlangan holda saqlang, 10 daqiqada eskirsin. Sessiyani yangilang, chiqish va barcha qurilmalardan chiqishni qo‘llang. Brauzerda Secure, HttpOnly, SameSite cookie va holatni o‘zgartiruvchi so‘rovlarda CSRF himoyasi bo‘lsin.
- [ ] Telegram tasdiqlashida bot konteksti, imzo, auth_date va eskirishni tekshiring. Boshlang‘ich almashuv oynasi 5 daqiqa. Bir xil tasdiqdan takroran sessiya yaratishni bloklang. Xaridor identifikatsiyasi sotuvchi huquqini bermaydi.

**Qabul** — eskirgan yoki qayta ishlatilgan havola, o‘zgartirilgan Telegram ma’lumoti va bekor qilingan sessiya rad qilinadi. Tokenlar logga chiqmaydi.

### B04. Tashkilot, do‘kon va filial

**Bog‘liq** — B03.

- [ ] Egani ro‘yxatdan o‘tkazishda tashkilot, do‘kon, filial, standart ombor va owner a’zoligini bitta tranzaksiyada yarating.
- [ ] Do‘kon almashtirish, global yagona ommaviy slug, mahalliy vaqt, til va valyutani kiriting. RLS uchun tenant kontekstini `SET LOCAL` yoki mos parametrli funksiya bilan o‘rnating.
- [ ] Ikkita tashkilot, uchta do‘kon, turli filiallar va bitta ko‘p a’zolikdagi foydalanuvchi uchun test ma’lumoti yarating.

**Qabul** — A do‘konidan B mahsulotiga ID bilan murojaat 404 beradi. Bir xil pool ulanishidan navbat bilan foydalanilganda ma’lumot aralashmaydi. A’zoligi bor foydalanuvchi do‘konni almashtira oladi.

### B05. Ruxsatlar va audit

**Bog‘liq** — B04.

- [ ] Owner, admin, sotuvchi, omborchi, moliya xodimi va kuryer rollarini tayyorlang. Har amal `resource.action` kodi va store/branch doirasi bilan tekshirilsin.
- [ ] Tannarxni ko‘rish, refund, eksport, tarif va rol boshqaruviga alohida ruxsat bering. Bir martalik taklif, bekor qilish, xodimni bloklash va huquq yangilanishini amalga oshiring.
- [ ] Auditda actor, tenant, amal, resurs, vaqt, request_id va maxfiy maydonlardan tozalangan farq saqlansin. Oddiy API auditni tahrirlay olmaydi.

**Qabul** — sotuvchi javobida tannarx yo‘q, kuryer faqat biriktirilgan yetkazmani ko‘radi, omborchi refund qilolmaydi. So‘nggi egani ikki parallel so‘rov ham o‘chira olmaydi.

### B06. Sozlamalar, tarif va modullar

**Bog‘liq** — B05.

- [ ] `effective-config` resolver, versiyalangan schema, default va override, sozlamani oldindan ko‘rish hamda qaytish imkoniyatini yozing.
- [ ] `enabled = implemented AND entitled AND configured AND permitted` bo‘yicha menyu imkoniyatlarini hisoblang. API har bir amalni mustaqil tekshiradi.
- [ ] Tarif limiti, foydalanish davri, limitga yetish va tarif pasayishini qo‘llang. Eski ma’lumotlar saqlanadi. Yangi limitdan oshadigan yaratish amali bloklanadi.

Do‘kon tariflari va aktiv limitlar kontrakti [ADR-002](adr/ADR-002.md) da, xavflari [threat modelda](plans-threat-model.md).

**Qabul** — 10 mahsulot limitida 9 ta mavjud bo‘lsa, ikki parallel yaratishning bittasi o‘tadi. Eski konfiguratsiyani tahrirlash 409 qaytaradi. Noto‘g‘ri bog‘liqlik maydon darajasidagi xato beradi.

### B07. Hodisalar, worker, media va xabarnomalar

**Bog‘liq** — B02, B04–B06.

- [ ] Biznes yozuvi va outbox eventni bitta tranzaksiyada saqlang. Dispatcher yuborilmagan yozuvlarni bloklab, River ishini qo‘shish va dispatched belgisini bitta tranzaksiyada bajarsin. Iste’molchi inbox orqali dublni tekshirsin.
- [ ] Eksponensial kechikish, jitter, vaqt chegarasi, 8 urinishdan so‘ng xato navbati va auditli qayta ishlashni kiriting. Tashqi servisda noaniq natija bo‘lsa, holatini tekshirmasdan pul operatsiyasini qayta yubormang.
- [ ] Yopiq S3 bucket, vaqtinchalik URL, MIME va haqiqiy fayl turi, hajm, rasm o‘lchamlari, preview, egasiz uploadlarni tozalash. V1 uchun JPG, PNG, WebP, har rasm 10 MiB gacha.
- [ ] Telegram va email adapterlari, xabar shablonlari, til va bildirishnoma afzalliklari. Telegram yozish huquqi bo‘lmasa, admin ichki bildirishnomasi saqlansin.

**Qabul** — commitdan so‘ng worker to‘xtatilsa, qayta ishga tushganda event bajariladi. Rollback qilingan hodisa yuborilmaydi. Begona foydalanuvchi yopiq fayl URLini ololmaydi. Tashqi tizimda aynan bir marta yetkazish kafolati va’da qilinmaydi.

### B08. Frontend Core

**Bog‘liq** — B03–B07. UI prototipi B01 dan boshlanishi mumkin.

- [ ] Admin va storefront uchun alohida routing, umumiy design tokens, klaviatura navigatsiyasi, yorug‘ va qorong‘i rejim, uz/ru tarjimalarini yarating.
- [ ] DataTable, DynamicForm, FieldRenderer, MoneyInput, QuantityInput, MediaUploader, VariantBuilder, FilterBar, StatusBadge, PermissionGate, FeatureGate, ActivityTimeline va tasdiqlash dialoglarini tayyorlang.
- [ ] Forma sxemasida matn, raqam, sana, vaqt, select, multi-select, checkbox va rasm turlari. Majburiylik, min/max, shartli maydon va siklsiz bog‘liqlik. Ixtiyoriy JS bajarilmaydi.
- [ ] TanStack Query cache kalitlarida tashkilot, do‘kon, filtr va til bo‘lsin. Do‘kon almashganda eski so‘rovlar bekor qilinsin. 401, 403, 409, 422, 429 va tarmoq uzilishi uchun alohida UI yarating.

**Qabul** — 360, 390, 768 va 1440 px ekranlarda asosiy jarayonlar ishlaydi. Majburiy maydon xatosi fokus oladi. Do‘kon almashganda avvalgi mijoz ma’lumoti bir lahzaga ham ko‘rinmaydi.

### B09. Katalog va variantlar

**Bog‘liq** — B06–B08.

- [ ] Kategoriya daraxti, mahsulot, atribut, variant, rasm, SKU, shtrix-kod, birlik, qoralama, nashr, arxiv va nusxalash funksiyalarini yozing.
- [ ] Kategoriya sikllarini bloklang. Kombinatsiya sonini oldindan hisoblang. Sotuvchi kerakli kombinatsiyalarni tanlasin. SKU noyobligi DB darajasida tekshirilsin.
- [ ] Ommaviy DTO, sotuvchi DTO va tannarxga ruxsatli DTOni ajrating. Qidiruv, cursor pagination, tartiblash va filtrlar kiriting.

**Qabul** — uch rang va to‘rt o‘lchamdan 12 kombinatsiya olinadi. Bittasi o‘chirilsa, faqat 11 tasi tanlanadi. Qoralama havola orqali ham sotilmaydi.

### B10. Narxlash

**Bog‘liq** — B09.

- [ ] Bitta server kalkulyatori orqali katalog, savatcha, qo‘lda buyurtma va checkout summasini hisoblang. Belgilangan, variant, og‘irlik, miqdor va qo‘shimcha narxlarni qo‘llang.
- [ ] Chegirma amal muddati, ustma-ust qo‘llash siyosati va summalar taqsimotini yozing. V1 da bitta satrga bitta satr chegirmasi va buyurtmaga bitta umumiy chegirma.
- [ ] Narx versiyasi va hisob tafsilotlarini qaytaring. Checkoutgacha narx o‘zgarsa `PRICE_CHANGED` va yangi hisobni bering, mijoz qayta tasdiqlasin.

**Qabul** — 1,25 kg × 180 000 + 30 000 bezak − 10% + 20 000 yetkazish = 249 500 so‘m. 50% avans 124 750 so‘m. Frontend yuborgan soxta jami qiymat qabul qilinmaydi.

### B11. Ombor va bron

**Bog‘liq** — B09, B07.

- [ ] Kirim, chiqim, sanash bo‘yicha tuzatish, transfer, bron, bo‘shatish, topshirish va qaytarish harakatlarini yagona inventory xizmati orqali bajaring.
- [ ] Ko‘p pozitsiyali so‘rovda balanslarni warehouse_id, variant_id tartibida bloklang. `on_hand - reserved >= requested` shartli UPDATE qo‘llang. Bir satr yetishmasa butun tranzaksiya bekor qilinadi.
- [ ] Bron uchun DB vaqti va standart 15 daqiqalik sozlanadigan TTL. Worker bilan birga kechikkan bronlarni davriy qayta tekshiruvchi ish yarating.

**Qabul** — oxirgi bir dona uchun 50 parallel so‘rovdan bitta bron. Ikki marta release qoldiqni oshirmaydi. 3 mahsulotdan biri yetishmasa hech biri band qilinmaydi. Harakatlar yig‘indisi balansga mos.

### B12. Savatcha, checkout va buyurtma

**Bog‘liq** — B10–B11. Mijoz bilan bog‘lash uchun hozircha minimal kontakt nusxasi yetarli.

- [ ] Savatcha bitta do‘kon va valyutaga tegishli. Sotuvchi yaratgan va xaridor bergan buyurtmalar bir xil application service’dan o‘tsin.
- [ ] Checkoutda huquq, konfiguratsiya, narx, media egaligi, qoldiq, idempotency, bron, buyurtma, tarix va outbox bir tranzaksiyada ishlasin. Tashqi provayder chaqiruvi commitdan keyin.
- [ ] Snapshotda nom, SKU, variant, tannarx, narx, chegirma, birlik, tanlangan maydonlar, siyosat versiyasi, manzil va manba saqlansin. Keyingi tahrir alohida versiya va sabab bilan.
- [ ] Buyurtmani tasdiqlash, tayyorlash, topshirish, bekor qilish, ichki izoh va xodim biriktirishni qo‘llang. Topshirish qoldiqdan faqat bir marta yechadi.

**Qabul** — bir kalit bilan 20 qayta so‘rovda bir xil order_id qaytadi. Mahsulot arxivlansa ham avvalgi buyurtma o‘zgarmaydi. Eski versiyadan tahrir 409 beradi.

### B13. Moliya, avans va refund

**Bog‘liq** — B12.

- [ ] Manual va fake provider adapterlarini yarating. Provayder hodisasi haqiqiyligi, merchant, valuta, summa va buyurtma mosligini tekshiring. Chek rasmi mustaqil to‘lov tasdig‘i bo‘lmaydi.
- [ ] Avans, qoldiq to‘lov, kassalar, xarajatlar, qisman va to‘liq refund, auditli reversal va balanslangan jurnalni yarating. Avansda kassa debet, mijoz avansi kredit. Topshirishda avans va qolgan debitorlik savdo hisobiga o‘tkaziladi.
- [ ] Bir paytdagi refundlar uchun to‘lovni bloklang. Muvaffaqiyatli va band qilingan qaytarish summasi tushgan puldan oshmasin. Qaytarilgan tovar qabul qilinganda alohida ombor amali bajarilsin.
- [ ] Kechikkan to‘lov va bron tugashi bir order lock orqali muvofiqlashtirilsin. Bo‘shatilgan qoldiq qayta tekshirilmaguncha avtomatik tasdiq yo‘q. Pul qayd qilinadi va operatorga tekshiruv vazifasi tushadi.

**Qabul** — 450 000 so‘mga 225 000 avans, 225 000 yakuniy to‘lov va 50 000 qaytarishdan keyin sof tushum 400 000. Takroriy callback yangi yozuv yaratmaydi. Jurnal har valyutada balanslangan.

### B14. Mijozlar va yetkazish

**Bog‘liq** — B12–B13.

- [ ] Kontaktlar, manzillar, savdo manbasi, buyurtma tarixi, rozilik va teglarni yozing. Telefonni normallashtiring. Ism yoki telefon o‘xshashligi asosida avtomatik birlashtirmang.
- [ ] Mavjud buyurtmalar bilan bog‘lashni takror bajariladigan backfill orqali bajaring. Qo‘lda birlashtirishda ruxsat va audit talab qilinsin.
- [ ] Olib ketish, belgilangan tarif, hudud va bepul yetkazish chegarasi. Xaridor va qabul qiluvchini alohida saqlang. Kuryerga faqat vazifasi doirasidagi kontakt berilsin.

**Qabul** — ikki tashkilotdagi bir telefon ikki mustaqil profil bo‘lib qoladi. Olib ketishda manzil shart emas. Boshqa odamga yuborilgan sovg‘a xaridor tarixida qoladi.

### B15. Hisobot va admin menyulari

**Bog‘liq** — B08–B14.

- [ ] Bosh sahifaga vazifalar, savdo, tushum, yangi buyurtmalar, to‘lanmagan qoldiq, past ombor va davr taqqoslashini chiqaring. Har ko‘rsatkichdan tegishli filtrlangan ro‘yxat ochilsin.
- [ ] Savdo, tushum, qaytarish, tannarx, xarajat va xaridor hisobotlari. Jurnal bilan solishtiruvchi kunlik tekshiruv va farq bo‘yicha ogohlantirish qo‘shing.
- [ ] CSV eksportni workerda tayyorlang. Formula sifatida bajarilishi mumkin bo‘lgan qiymatlarni zararsizlantiring. Yuklashda ruxsatni yana tekshiring.

**Qabul** — Toshkent bo‘yicha yarim tunning ikki tomonidagi sotuvlar tegishli kunlarga tushadi. Avans ikki marta savdoga qo‘shilmaydi. Eksport jami va panel bir xil davrda mos keladi.

### B16. Telegram Mini App va sotuvchidan xaridorgacha to‘liq oqim

**Bog‘liq** — B03, B07–B15.

- [ ] BotFather’da test bot, HTTPS Mini App va startapp marshrutini sozlang. Ommaviy slug yoki opaque kod orqali do‘kon va mahsulotni toping. Havola kirish vakolati bermaydi.
- [ ] Katalog → mahsulot → parametrlar → savatcha → kontakt → yetkazish → tasdiq → buyurtma holati. Orqaga tugmasi, safe area, past tezlik, qayta ochish va ikki marta bosishni sinang.
- [ ] Webhook secretini tekshiring, `(bot_id, update_id)` bo‘yicha takrorni ajrating. Sotuvchining Telegram amalida uning bog‘langan a’zoligi va joriy huquqi tekshirilsin.
- [ ] Sotuvchi panelidan rang, logotip, do‘kon holati, majburiy maydonlar, mahsulot havolasi va oldindan ko‘rishni boshqaring.

**Qabul** — Android va iOS Telegram testida mahsulot havolasi kerakli variantlar sahifasini ochadi. Buyurtma adminga tushadi, admin tasdiqlaydi, xaridor tarixda natijani ko‘radi. Haqiqiy qurilma testi bajarilmasa reliz hisobotida ochiq qoladi.

### B17. Yadro sifatini tekshirish

**Bog‘liq** — B01–B16.

- [ ] 7–9-bo‘limlardagi parallel so‘rov, izolyatsiya, yuklama, tiklash, migratsiya va nosozlik sinovlarini bajaring.
- [ ] Qoldiq va jurnal bo‘yicha buzilgan invariantlarga avtomatik ogohlantirish yarating. Yangi versiyani staging’da chiqarib, oldingi ilova versiyasiga qaytishni mashq qiling.
- [ ] Sxema diagrammasi, API namunalari, test natijasi, ishlash ko‘rsatkichlari, ochiq xatolar va chiqarish qarorini yozing.

**Qabul** — P0 oqimlarida ma’lumot aralashuvi, pul yoki qoldiq tafovuti, jiddiy ochiq xato yo‘q. Yuklama va tiklash hisoboti haqiqiy o‘lchovlar bilan biriktirilgan.

### B18. Uchta biznesda kengayish sinovi

**Bog‘liq** — B17.

- [ ] Kiyim, qandolat, mebel uchun versiyalangan shablon va demo ma’lumot yarating. Jadvaldagi P1 mexanizmlarini minimal to‘liq ishlaydigan adapterlar bilan ulang.
- [ ] Kalendar sloti va ombor resursi birgalikda kerak bo‘lsa, bitta tranzaksiyada band qilinsin. Qabul qilingan taklif va avans ishlab chiqarishga o‘tish shartini belgilasin.
- [ ] 8-bo‘limdagi uch ssenariyni E2E bajaring. Yadroga soha nomi kiritilsa, sababni ADR bilan hujjatlashtirib, qayta foydalaniladigan interfeys ajrating.

**Qabul** — yangi do‘konlar konfiguratsiya orqali ochiladi, eski do‘kon sozlamasi o‘zgarmaydi. Har uch ssenariyda B17 regressiya sinovlari qayta o‘tadi.

## 6. API va interfeys kontrakti

### 6.1. Umumiy standart

API bazasi `/api/v1`. Quyida `S` sotuvchi uchun `/stores/{store_id}`, `P` xaridor uchun `/shop/{slug}`. OpenAPI har amalning request, response, auth, ruxsat, pagination va xato misollarini belgilaydi. Har javobda `X-Request-ID`. Yaratish 201, fon vazifasi 202, muvaffaqiyatli o‘chirish 204. Ro‘yxatlarda default 25, maksimal 100, barqaror cursor va `next_cursor`.

| Amal | Endpoint | Shart |
|---|---|---|
| Kirish | POST /auth/email/request, /auth/email/verify, /auth/telegram, /auth/logout, /auth/{provider}/start, GET /auth/{provider}/callback | Rate limit va tasdiq |
| Profil | GET /me, /me/stores | Faol sessiya |
| Do‘kon | POST /organizations, GET/PATCH S/settings, GET S/effective-config | Owner yoki tegishli ruxsat |
| Dastlabki sozlash ([tartib](login.md#store-setup)) | GET/PUT S/setup, POST S/setup/finish | store.settings_update |
| Xodim | POST S/invitations, PATCH S/members/{id} | members.manage |
| Katalog | GET/POST S/products, GET/PATCH S/products/{id} | products.read yoki products.write |
| Media | POST S/media/uploads, POST S/media/{id}/complete | media.write |
| Ombor | GET S/inventory, POST S/inventory/movements | inventory.read yoki inventory.adjust |
| Ommaviy | GET P/products, GET P/products/{slug} | Faqat e’lon qilingan mahsulot |
| Savatcha | POST P/carts, PUT P/carts/{id}/items/{line_id} | Savatcha egasi |
| Hisob | POST P/checkout/preview, POST P/checkout | Checkout uchun identifikatsiya va idempotency |
| Savdo siyosati ([tartib](payments.md#sales-policy)) | GET S/sales-policy/v2, PUT S/sales-policy/v2/draft, POST S/sales-policy/v2/activate (eski mijozlarga /v2 siz yo‘llar saqlangan) | store.read yoki store.settings_update |
| Savdo holati ([tartib](payments.md#opening-of-a-store)) | GET/POST S/sales-state, PUT S/sales-state/sections | store.read, store.sales_manage (faqat ega) yoki store.settings_update |
| Sotuvchi | GET/POST S/orders, GET S/orders/{id}, POST S/orders/{id}/transitions | orders.read, orders.create yoki orders.transition |
| Xaridor | GET P/me/orders, GET P/me/orders/{id} | O‘z buyurtmasi |
| To‘lov | POST S/orders/{id}/payments, POST S/payments/{id}/refunds | payments.record yoki refunds.create |
| To‘lov usuli ([tartib](payments.md)) | GET S/payment-methods, PATCH S/payment-methods/{method}, POST P/me/orders/{id}/payment-attempts, GET/POST P/me/orders/{id}/payment-attempts/{attempt}/receipt | finance.read, finance.settings yoki o‘z buyurtmasi |
| Integratsiya | POST /webhooks/payments/{provider}/{merchant_ref}, /webhooks/telegram/{bot_ref} | Provider bo‘yicha tekshirilgan so‘rov |
| Mijoz chati ([tartib](bots.md#buyer-chats)) | GET S/chats, GET/PATCH/DELETE S/chats/{id}, POST S/chats/{id}/read, GET/POST S/chats/{id}/messages, POST S/chats/{id}/photos, POST S/orders/{id}/chat | chat.read, chat.write yoki chat.delete |
| Mijoz, moliya | GET S/customers, GET S/journal, POST S/expenses | Resurs bo‘yicha ruxsat |
| Hisobot | GET S/reports/sales, POST S/exports, GET S/jobs/{id} | reports.read yoki exports.create |
| P1 | GET P/slots, POST S/quotes, POST P/quotes/{id}/accept | Faol modul va egasi |

Buyurtma, to‘lov, refund va ombor yozuvlarida `Idempotency-Key` majburiy. Scope — tenant, do‘kon, actor, amal, kalit. Birinchi natijani va kanonik so‘rov xeshini saqlang. Bir xil kalit va body bo‘lsa avvalgi natija, boshqa body bo‘lsa 409. Parallel ishlov davom etsa `REQUEST_IN_PROGRESS` qaytsin. Qayta javobda ham joriy ruxsat tekshiriladi. Oddiy kalitlarni 72 soat saqlash boshlang‘ich parametr. Moliyaviy manba va provider tranzaksiya ID noyobligi alohida uzoq muddatli cheklovga ega.

Tahrirda `If-Match` yoki majburiy `expected_version`. 400 sintaksis, 401 sessiya, 403 huquq, 404 topilmadi yoki boshqa tenant, 409 holat konflikti, 422 maydon xatosi, 429 limit, 503 vaqtinchalik nosozlik. Xatoda SQL, stack trace yoki maxfiy qiymat chiqmasin.

Checkout uchun soddalashtirilgan so‘rov tanasi

```json
{
  "cart_id": "9ecb01d3-9a8a-4746-8b92-725337289ad2",
  "expected_version": 4,
  "pricing_revision": "rev_17",
  "fulfillment_option_id": "0d3f6f0e-1f0b-5c55-9d5a-0f6f3a8f2b11",
  "payment_option_id": "6b0a3c52-7c1e-5d0f-8a44-2f9f0f3c9e27",
  "source_code": "tg_catalog"
}
```

Olish va to‘lov variantlarini server beradi. ID faqat shu do‘konga tegishli. Server checkout tranzaksiyasida, bron yoki to‘lovdan oldin har tanlovni qayta tekshiradi. `pricing_revision` narx, savdo siyosati va to‘lov usuli versiyalarini qamraydi. Ulardan biri o‘zgarsa, javob 409. Mahsulot qoidalarida [product.md](product.md) (v2.2) ustun, texnik arxitekturada ushbu hujjat amal qiladi.

Konflikt javobi

```json
{
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message_key": "checkout.insufficient_stock",
    "fields": [{"path": "items[0].quantity", "available": "1"}],
    "request_id": "req_demo_01"
  }
}
```

### 6.2. Holatlar va o‘tishlar

| Obyekt | Ruxsat etilgan asosiy yo‘l | Istisno |
|---|---|---|
| Buyurtma | draft → pending → confirmed → processing → ready → completed | pending, confirmed, processing yoki ready dan cancelled, sabab va kompensatsiya bilan |
| Bron | held → committed → consumed | held → expired/released, committed → released faqat bekor qilishda |
| To‘lov yig‘indisi | unpaid → partial → paid | To‘liq to‘lovda partial o‘tkaziladi. Refund alohida none/partial/full |
| Yetkazish | unassigned → assigned → in_transit → delivered | failed → assigned yoki returned. Olib ketishda awaiting_pickup → picked_up |
| P1 taklif | requested → quoted → accepted → converted | rejected, expired, yangi versiya oldingisini bekor qiladi |
| P1 ishlab chiqarish | queued → active → review → ready | review → active, sabab bilan |

Tez tayyor mahsulot uchun confirmed → ready mumkin. Tasdiqlashda zarur avans, aktiv qoldiq va slot tekshiriladi. V1 da bitta topshirish, to‘liq hisob-kitob va delivered yoki picked_up bo‘lganda completed. Bekor qilish tayyorlangan mahsulotni avtomatik omborga qo‘shmaydi. To‘langan buyurtmada refund vazifasi yoziladi. Topshirilgan buyurtmaga qaytarish hujjati ochiladi. Har o‘tish tranzaksiyada versiya, oldingi holat, actor, sabab va vaqt bilan saqlanadi.

### 6.3. Admin panel va navigatsiya

| Guruh | P0 sahifalar | Keyin ochiladigan imkoniyatlar |
|---|---|---|
| Operatsiyalar | Bosh sahifa, buyurtmalar, mahsulotlar, ombor, bronlar | Kalendar, narx so‘rovlari, ishlab chiqarish, obunalar |
| Xaridor | Mijozlar, manzillar, yetkazish vazifalari | Muloqotlar, marketing, avtomatlashtirish |
| Hisob | Moliya, tranzaksiyalar, refundlar, hisobotlar | Kengaytirilgan foyda va reklama hisoboti |
| Biznes | Do‘kon dizayni, xodimlar, integratsiyalar, sozlamalar, tarif va limitlar | Pullik tarif integratsiyasi va tashqi API |

Mobil pastki menyu — Bosh sahifa, Buyurtmalar, Yaratish, Mahsulotlar, Menyu. Yaratish oynasida ruxsatga qarab buyurtma, mahsulot, mijoz, kirim va xarajat ko‘rinadi. Har sahifada yuklanish, bo‘sh natija, tarmoq xatosi, qayta urinish va ruxsat cheklovi ko‘rinishlari bo‘lsin. SSE faqat yangilanish signali uchun, qayta ulanishdan so‘ng holat API’dan olinadi.

## 7. Sifat va ishlash tezligi

### 7.1. Yuklama profili

Staging uchun boshlang‘ich profil — 4 vCPU, 8 GB RAM, NVMe, bitta API va worker. k6 boshqa mashinada. 100 do‘kon, jami 100 ming mahsulot, 300 ming variant va 500 ming tarixiy buyurtma. Test dataset versiyasi, resurs chegaralari, commit va DB indekslarini hisobotga yozing.

2 daqiqa qizdirish, 15 daqiqa 100 so‘rov/soniya, keyin 2 daqiqa 200 so‘rov/soniya va 5 daqiqa tiklanish. Trafik ulushi — 50% katalog, 15% qidiruv, 10% qoldiq, 10% oddiy API, 5% checkout, 5% dashboard, 5% webhook. O‘qish va yozish tenantlar bo‘yicha taqsimlansin. So‘rovlarning issiq va sovuq kesh natijalari alohida yoziladi.

| Operatsiya | Barqaror davrda p95 maqsad |
|---|---:|
| Oddiy API, qoldiq, webhookni doimiy saqlab qabul qilish | 100 ms |
| Katalog | 150 ms |
| Qidiruv | 200 ms |
| Checkout, dashboard | 300 ms |
| Keshdan o‘qish | 50 ms |

Vaqt serverga kirishdan javobgacha, DB va queue yozuvlarini qo‘shib o‘lchanadi. Tashqi HTTP va qurilma vaqti alohida. Kutilmagan xato ulushi 0,5% dan past, invariant buzilishi 0. Cho‘qqida p99, CPU, RAM, lock wait, pool kutishi, outbox yoshi va tiklanish vaqti yozilsin. Testdan keyin navbat 5 daqiqada odatiy holatga qaytsin. Natija past bo‘lsa avval slow query, N+1, indeks, payload va pool tahlil qilinadi.

### 7.2. Majburiy avtomatik sinovlar

| ID | Sinov | Kutilgan dalil |
|---|---|---|
| T01 | Begona tenant ID bilan ro‘yxat, detal, tahrir, fayl, eksport, SSE va worker | Nol sizib chiqish, yozuv o‘zgarmagan |
| T02 | Oxirgi qoldiqqa 50 parallel checkout | Bitta muvaffaqiyat, qoldiq manfiy emas |
| T03 | Bir kalit bilan 20 checkout va o‘zgargan body | Bitta buyurtma, o‘zgargan body 409 |
| T04 | Callback dubl, tartibsiz callback, muddati o‘tgan bron | Yagona tushum, noto‘g‘ri tasdiq yo‘q |
| T05 | Ikki parallel refund yig‘indisi mavjud tushumdan ko‘p | Ortiqcha qaytarish rad qilinadi |
| T06 | Narx, forma, mahsulot nomi va tarif keyin o‘zgaradi | Snapshot hamda eski majburiyat saqlanadi |
| T07 | Worker commitdan so‘ng to‘xtaydi, Redis yoki Telegram ishlamaydi | Buyurtma yo‘qolmaydi, tiklangach qayta ishlanadi |
| T08 | 1000 tasodifiy kirim, bron, release, sotuv va qaytarish | Har qadamda balans va harakatlar teng |
| T09 | Chegirma taqsimoti, kasr miqdorlar va qisman qaytarish | Birliklar yig‘indisi jami bilan teng |
| T10 | Ruxsat bekor qilinib ochiq sessiyada qayta amal qilinadi | Darhol rad, maxfiy maydonlar berilmaydi |
| T11 | Qarama-qarshi vaqtdagi slot so‘rovlari, taklifning eski versiyasi | Limit oshmaydi, eski taklif 409 |
| T12 | Backupdan yangi muhitga tiklash | Nazorat buyurtmasi, jurnal, qoldiq va fayl mos |

T11 B18 da majburiy. Har PRda tegishli unit va integratsiya testlari, merge oldidan `go test -race ./...`, UI testlar, OpenAPI diff va asosiy E2E bajariladi. Yuklama va tiklash alohida muhitda bajariladi.

## 8. Uchta amaliy qabul ssenariysi

### A. Kiyim-kechak

Qora M o‘lchamda 1 dona ko‘ylak, 249 000 so‘m. Ikkita xaridor birga checkout qiladi. Birinchi bron oladi, ikkinchisi qoldiq xatosini ko‘radi. 15 daqiqa o‘tib to‘lov bo‘lmasa bron bo‘shaydi. Ikkinchi xaridor sotib oladi va olib ketadi. Yakuniy qoldiq 0, bron 0, tushum 249 000. Birinchi buyurtma bekor qilingan. Test soati boshqariladigan bo‘lsin.

### B. Qandolat

Kunlik quvvat 10 kg, shundan 8 kg band. Xaridor 2 kg tort, rasm, yozuv va vaqt tanlaydi. 1 kg 180 000 va bezak 90 000. Jami 450 000, avans 225 000. Avansgacha slot vaqtincha band, keyin tasdiqlanadi. Qo‘shimcha 1 kg buyurtma rad etiladi. Ishlab chiqaruvchi topshiriqni ko‘radi. Qolgan summa olinadi, buyurtma topshiriladi. Hisobotda bir savdo va ikki to‘lov bor.

### C. Mebel

O‘lcham va rasm asosida narx so‘raladi. Birinchi taklif 4 000 000, ikkinchisi 4 500 000 so‘m. Eski havola rad qilinadi. Ikkinchi taklif ikki marta tasdiqlansa ham bitta buyurtma yaratiladi. 30% avans 1 350 000. Ishlab chiqarish boshlanadi, qolgan 3 150 000 olinadi. Yetkazishdan keyin ochiq qarz 0. Rasm faqat vakolatli foydalanuvchilarga ko‘rinadi.

## 9. Chiqarish va topshirish mezonlari

### 9.1. Ishga tushirish

1. `local`, `test`, `staging`, `production` uchun DB, bucket, token va webhooklarni ajrating. Production ma’lumotini testga ko‘chirmang.
2. CI tasdiqlangan commitdan image yaratsin. Secretlar deploy vaqtida berilsin. Caddy HTTPS, aniq CORS originlari va so‘rov hajmi cheklovlarini sozlang.
3. Sxemani avval kengaytiring, so‘ng mos API va worker chiqaring. Backfill kichik bo‘laklarda ishlasin. Eski ustun keyingi relizda olib tashlansin.
4. Staging’da egani yaratish, mahsulotni e’lon qilish, checkout, to‘lov, topshirish va hisobotni tekshiring. Production smoke test haqiqiy xaridor yoki real pulga tegmasin.
5. Xato paytida yangi funksiyani flag orqali yoping, mos oldingi image’ga qayting. Ma’lumot yo‘qotadigan avtomatik down migratsiya bajarmang.

### 9.2. Kuzatuv va tiklash

- Metrikalar — API p95/p99, 5xx, pool, deadlock, worker navbati, expired bronlar, to‘lov tafovutlari, disk va backup yoshi. Telefon, fayl URL, cookie, token va Telegram initData loglanmaydi.
- Dastlabki signal chegaralari — 5 daqiqada 5xx 1% dan yuqori, eng eski yuborilmagan outbox 2 daqiqadan katta, disk 80% dan yuqori. Tenant aralashuvi yoki jurnal tafovuti darhol kritik signal.
- Tiklash maqsadi — RPO 15 daqiqa, RTO 2 soat. Kunlik baza nusxasi, uzluksiz WAL arxivi, alohida joydagi shifrlangan nusxalar, media versiyalash va alohida zaxira. Har oy izolyatsiyalangan tiklash sinovi. Haqiqiy RPO/RTO o‘lchanadi.
- Tiklashda tashqi xabar va moliyaviy workerlar vaqtincha to‘xtatiladi. Backupdan keyingi provider yozuvlari solishtiriladi, dubl yo‘qligi tekshiriladi, keyin navbat qayta ochiladi.

### 9.3. Tayyorlik ro‘yxati

- [ ] Toza muhitda ishga tushirish README va `make` buyruqlari bilan takrorlanadi.
- [ ] ER diagramma, modul egaligi, OpenAPI, sozlama sxemasi va ADRlar repositoryda.
- [ ] Har bir migratsiya, permission va yangi biznes qoidasining avtomatik testi mavjud.
- [ ] Demo tenantlar, test adapterlari va uch ssenariy uchun seed skriptlari topshirilgan.
- [ ] Izolyatsiya, yuklama, zaxiradan tiklash va regressiya hisobotida commit, sana, muhit va natija ko‘rsatilgan.
- [ ] Incident yo‘riqnomalari to‘lov va refund tafovuti, stuck job, muddati o‘tgan bron va noto‘g‘ri deployni qamrab oladi.
- [ ] Real to‘lovga chiqishdan oldin sotuvchi merchant modeli, provider shartlari, fiskal jarayon, ma’lumot saqlash joyi va muddatlari alohida tasdiqlangan.
- [ ] B18 yakunida qaysi mexanizmlar ishlashi, qaysilari faqat rejalashtirilgani va qolgan texnik qarz ro‘yxati berilgan.

**Birinchi PR** B01 bilan cheklanadi. Undan keyingi har bir PR tegishli bosqich, migratsiya ta’siri, tekshirish buyruqlari, olingan natija va orqaga qaytish usulini ko‘rsatadi. Sinov ishga tushirilmagan bo‘lsa, holati ochiq yoziladi.

## 10. Muhandislik manbalari

- [PostgreSQL — Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) va [Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- [Go — Executing transactions](https://go.dev/doc/database/execute-transactions) va [sqlc](https://docs.sqlc.dev/)
- [River — Transactional enqueueing](https://riverqueue.com/docs/transactional-enqueueing)
- [Telegram — Mini App ma’lumotini tekshirish](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
- [OWASP — Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [Vite — Features](https://vite.dev/guide/features)

Ushbu hujjat ishlab chiqish uchun topshiriq. Undagi belgilash kataklari bajarilgan ish yoki o‘tkazilgan testni anglatmaydi.
