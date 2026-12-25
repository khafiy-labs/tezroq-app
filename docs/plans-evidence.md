# Tarif va limitlar: tekshiruv dalillari

Bu hujjat [threat modeldagi](plans-threat-model.md) har bir tahdidni va B22 qabul stsenariylarini bajariladigan testga bog‘laydi. `tests/plans_test.go` jadvaldagi har bir test nomi kodda borligini va hech bir tahdid tushib qolmaganini tekshiradi.

Test nomlari quyidagicha o‘qiladi:

- `Test…` va `check…` — `database` va `internal` dagi Go testlari. Ular haqiqiy PostgreSQL 17 da, `tezroq_api` va `tezroq_worker` rollari bilan ishlaydi. `check…` testlari `TestRuntimeGrants` ichida chaqiriladi.
- `….spec.ts` — brauzer testlari. API ularda taqlid qilingan. Tarif testlari Chromium va WebKit’da, 360, 390 va 1440 px kenglikda ishlaydi.

## Tahdidlar

| ID | Testlar | Nima tasdiqlanadi |
| --- | --- | --- |
| P01 | `TestPlanRuntimeRoles`, `TestPlanModel`, `TestPlanRequest`, `TestPlanStorageQuota` | Har bir tarif jadvalida RLS va FORCE bor. Runtime rol begona qatorni ko‘rmaydi va yozmaydi. Begona ariza va fayl uchun 404 |
| P02 | `TestPlanRequest`, `TestPlanOperator`, `TestPlanAccess` | Ortiqcha `status`, `price_minor`, `paid`, `plan` va `limit` maydonlari rad etiladi, qator paydo bo‘lmaydi |
| P03 | `TestPlanRequest`, `TestPlanOperator`, `TestPlanCatalog` | Begona `Origin` bilan ariza, grant va qoralama 403 oladi |
| P04 | `TestPlanRequest`, `TestPlanModel` | Parallel so‘rovlar bitta ariza yaratadi. Shu kalit boshqa tana bilan 409 oladi |
| P05 | `TestPlanOperator`, `TestPlanModel` | Parallel tasdiqdan bitta grant qoladi, eskirgan versiya 409 oladi |
| P06 | `checkBots`, `checkChatStores`, `TestPlanOldSales` | Boshqa bot imzosi rad etiladi, sessiya faqat o‘z botining do‘konida ishlaydi. Tarif nomli tugma va buyruq hech narsani o‘zgartirmaydi |
| P07 | `TestPlanOperator`, `TestPlanCatalog`, `TestPlanRuntimeRoles` | Ega, xodim va ruxsatsiz admin grant bera olmaydi. Runtime rol grant yozadigan ichki funksiyani chaqira olmaydi |
| P08 | `TestPlanSupportAccess`, `TestPlanModel` | Do‘konni ochgan admin ariza yubormaydi, bekor qilmaydi va kontaktni ko‘rmaydi |
| P09 | `TestPlanCatalogQuota`, `TestPlanStaffQuota`, `TestPlanStorageQuota`, `TestPlanImportQuota` | Oxirgi joyga parallel yaratishdan bittasi o‘tadi |
| P10 | `TestPlanOrderQuota`, `TestPlanQuotaRollback` | Oxirgi joyga bitta buyurtma o‘tadi. Takroriy so‘rov bir marta sanaladi, xato hisobni qaytaradi |
| P11 | `TestPlanChangeRace`, `TestPlanOrderQuota` | Kutib turgan yaratish qulfdan keyingi amaldagi tarifni ishlatadi: pasaytirishdan keyin rad etiladi, oshirishdan keyin o‘tadi. Tarif o‘zgarishi hisob va grace’ni yangilamaydi |
| P12 | `TestPlanAccess`, `TestPlanOperator`, `TestPlanSupportAccess`, `TestPlanNoticeDelivery` | Olingan rol, tugagan sessiya, muddat va operator ruxsati keyingi so‘rovdayoq ishlaydi |
| P13 | `TestOrderCreatorsAskThePlan`, `TestPlanOrderQuota`, `TestPlanQuoteOrders`, `TestPlanImportQuota`, `TestDenied` | Buyurtma yaratadigan har bir funksiya tarifni so‘raydi. Bevosita API, import va takliflar limitni aylanib o‘tmaydi. Noma’lum amal rad etiladi |
| P14 | `TestPlanCatalogQuota`, `TestPlanStaffQuota` | Arxivdan qaytarish, variantni yoqish, blokdan chiqarish va eski taklif ham joy so‘raydi |
| P15 | `TestPlanStorageQuota`, `TestPlanUnusedMedia` | Soxta rasm, noto‘g‘ri MIME va begona fayl rad etiladi. Uzilgan yuklash joyni bo‘shatadi |
| P16 | `TestPlanRequest` | Kuniga beshtadan ortiq ariza 429 oladi, bekor qilish ham hisobni bo‘shatmaydi |
| P17 | `TestPlanOrderReversal`, `TestPlanOrderGrace`, `TestPlanUsageNotices` | Faqat operator sabab bilan tuzatadi va bu auditda qoladi. Ega 70, 90 va 100 % da xabar oladi |
| P18 | `TestPlanPrivateData`, `TestPlanRequestQueue`, `TestPlanNoticeDelivery`, `TestPlanText` | Kontakt va izoh log, audit, outbox, xabar va ro‘yxatda yo‘q, xatoda ham |
| P19 | `TestPlanRequest`, `TestPlanContactRetention` | Roziliksiz ariza 422 oladi. 180 kundan keyin kontakt o‘chadi, holat va audit qoladi |
| P20 | `TestPlanOldSales`, `TestPlanOrderQuota`, `TestPlanCatalogQuota` | Limitdan oshgan do‘konda eski buyurtma, to‘lov, refund va eksport ishlaydi, mahsulot o‘chmaydi |
| P21 | `TestPlanMonthBoundary`, `TestPlanOrderQuota` | 31-yanvar 23:30, 23:59 va 1-fevral 00:00 to‘g‘ri oyga tushadi. Do‘kon mintaqasi ta’sir qilmaydi |
| P22 | `TestPlanModel`, `TestPlanRuntimeRoles` | Sababsiz yoki ijrochisiz grant saqlanmaydi. Tarix o‘zgarmaydi va o‘chmaydi |
| P23 | `TestPlanPrivateData`, `TestPlanOperator`, `TestPlanStats` | Grant to‘lov va jurnal jadvallariga yozmaydi. Nominal summa sinov va tugagan tariflarni sanamaydi |
| P24 | `TestPlanAccess`, `TestPlanOrderQuota` | Buzilgan resolver `enforce` da rad etadi, `off` va `shadow` da savdoni to‘xtatmaydi |
| P25 | `TestPlanOrderQuota`, `order.spec.ts` | Xaridor javobida tarif, limit va son yo‘q |
| P26 | `TestPlanOperator`, `TestPlanSecurityLimit` | Noma’lum ko‘rsatkich va xavfsizlik chegarasidan katta override rad etiladi. Import hech qaysi tarifda 100 qatordan oshmaydi |
| P27 | `TestPlanMigrationCycle`, `TestPlanUpgrade` | 106–112 migratsiyalari pastga va qayta yuqoriga o‘tganda sxema bir xil qoladi. Backfill bitta Free beradi, operator qarori bor bazada rollback to‘xtaydi |

## Qabul stsenariylari

| ID | Stsenariy | Testlar |
| --- | --- | --- |
| A01 | Yangi do‘kon avtomatik Free oladi | `TestPlanModel`, `checkOnboarding` |
| A02 | Eski do‘kon o‘zgarmaydi, backfill takrorlansa xavfsiz | `TestPlanUpgrade` |
| A03 | Ega ariza yuboradi, tarif o‘zgarmaydi | `TestPlanRequest`, `plan.spec.ts` |
| A04 | Bitta faol ariza, bekor qilish va kunlik cheklov | `TestPlanRequest` |
| A05 | Operator arizani ko‘radi, bog‘lanadi va aniq muddatga grant beradi | `TestPlanOperator`, `TestPlanRequestQueue`, `platform.spec.ts` |
| A06 | Rad etish sabab talab qiladi, ega ichki sababni ko‘rmaydi | `TestPlanOperator`, `platform.spec.ts` |
| A07 | Ikki parallel tasdiqdan bittasi o‘tadi | `TestPlanOperator` |
| A08 | Uzaytirish, rejalangan tugash va almashtirish | `TestPlanOperator` |
| A09 | Muddatdan keyin 72 soat, so‘ng Free | `TestPlanOperator`, `TestPlanAccess` |
| A10 | Tarif versiyasi: qoralama, nashr, eski do‘kon o‘z versiyasida qoladi | `TestPlanCatalog`, `platform.spec.ts` |
| A11 | 50-mahsulot uchun poyga | `TestPlanCatalogQuota` |
| A12 | SKU, kategoriya va rasm limiti | `TestPlanCatalogQuota` |
| A13 | Xodim limiti, taklif va blokdan chiqarish | `TestPlanStaffQuota` |
| A14 | Fayl hajmi limiti | `TestPlanStorageQuota` |
| A15 | Excel import limiti va qisman xatoda to‘liq qaytish | `TestPlanImportQuota`, `catalog-import.spec.ts` |
| A16 | 20 buyurtma, bitta grace, keyin blok | `TestPlanOrderQuota`, `TestPlanOrderGrace` |
| A17 | Takroriy so‘rov, bekor qilish va refund hisobni o‘zgartirmaydi | `TestPlanOrderQuota` |
| A18 | 31-yanvar 23:30 va 1-fevral chegarasi, Toshkent vaqti | `TestPlanMonthBoundary` |
| A19 | Tarif almashsa oylik hisob yangilanmaydi | `TestPlanOrderQuota`, `TestPlanMonthBoundary` |
| A20 | Pasaytirishdan keyin eski buyurtma va refund yakunlanadi | `TestPlanOrderQuota`, `TestPlanOldSales` |
| A21 | Ega 70, 90 va 100 % da bir martadan xabar oladi | `TestPlanUsageNotices`, `TestPlanNoticeDelivery` |
| A22 | Tugashdan 7, 3, 1 kun oldin, tugaganda va 72 soatdan keyin xabar | `TestPlanExpiryNotices` |
| A23 | `off`, `shadow` va `enforce` rejimlari | `TestPlanAccess`, `TestPlanCatalogQuota` |
| A24 | Limitda forma ma’lumoti yo‘qolmaydi | `product-edit.spec.ts`, `catalog-import.spec.ts` |
| A25 | Xaridor umumiy javob oladi va so‘rov qoldiradi | `order.spec.ts` |
| A26 | Bitta egada bitta do‘kon (KHA-134, KHA-171) | `checkOwnership`, `checkOnboarding` |
| A27 | Brauzerdagi xaridor manzili 404 (KHA-171) | `checkOnboarding`, `root-routing.spec.ts` |

## Zaxira nusxa

2026-12-25 da PostgreSQL 17 da qo‘lda tekshirildi:

1. Bo‘sh baza 112-migratsiyagacha ko‘tarildi, `database/seed/multistore.sql` yuklandi. Unga grant, override va foydalanish yozuvlari qo‘shildi.
2. `pg_dump -Fc` bilan nusxa olindi va `pg_restore --exit-on-error` bilan yangi bazaga tiklandi.
3. `tezroq` va `jobs` dagi hamma jadvalning qator soni va MD5 yig‘indisi, RLS siyosatlari hamda funksiyalar va ularning huquqlari ikki bazada bir xil chiqdi.
4. Tiklangan bazada `tezroq_api` do‘kon kontekstisiz grantlarni ko‘rmadi va grantni o‘zgartira olmadi. Do‘kon konteksti bilan Pro tarifi va override limiti o‘qildi.

WAL va shifrlangan nusxadan tiklash mashqi `tests/restore.sh` da. U bu bosqichda ishga tushirilmadi.

## Qolgan cheklovlar

- Ko‘p Telegram akkaunti bilan soxta buyurtma berib Free kvotani tugatish mumkin. `enforce` dan oldin `shadow` hisobini ko‘rib chiqing.
- Brauzer testlari API’ni taqlid qiladi. Haqiqiy Telegram, pochta va domen bilan sinov KHA-184 pilotiga qoladi.
- Xabar kamida bir marta yetkaziladi. Worker yuborish va qayd oralig‘ida to‘xtasa, oluvchi xabarni ikki marta olishi mumkin.
- Migratsiyagacha yuklangan rasmlarning hajmi noma’lum va saqlash limitiga kirmaydi. “Tariflar” sahifasining API javobida ular `files_without_size` sifatida sanaladi.
- Tarif operatorining xatosiga qarshi ikkinchi odam tasdig‘i yo‘q. Tasdiqlash oynasi, sabab va audit bor.
- Production’da hamma ko‘rsatkich `off` rejimida qoladi. Yoqish, domen va token o‘zgarishi alohida ruxsat talab qiladi.
