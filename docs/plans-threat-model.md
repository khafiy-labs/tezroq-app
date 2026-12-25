# Tarif va limitlar: threat model

Bu hujjat [ADR-002](adr/ADR-002.md) uchun tahdid, nazorat va qabul testlarini belgilaydi. “Hozirgi holat” ustuni `70b6b97` commitidagi kodga asoslangan. “Nazorat” va “Qabul testi” ustunlari B22 vazifalari uchun talab. [Dalillar hujjati](plans-evidence.md) har bir qatorni bajariladigan test bilan bog‘laydi.

## Himoya qilinadigan narsalar

- Do‘kon tarifi, uning muddati va override.
- Foydalanish hisobi va grace holati.
- Arizadagi kontakt va rozilik.
- Tarif qarorlarining audit tarixi.
- Sotuvchining savdosi: tarif xatosi eski buyurtma, refund yoki eksportni to‘xtatmasligi kerak.

## Ishonch chegaralari

| Ishtirokchi | Tarif bo‘yicha huquqi | Ishonilmaydigan ma’lumot |
| --- | --- | --- |
| Mehmon va xaridor | Yo‘q. Faqat buyurtma yoki so‘rov qoldiradi | So‘rov tanasi, host, `initData`, retry kaliti |
| Xodim (admin, operator, kuryer va boshqalar) | Rol doirasida limit holatini ko‘radi. Ariza bermaydi | So‘rovdagi do‘kon, rol yoki tarif qiymati |
| Do‘kon egasi | O‘z do‘koni uchun ariza yuboradi va bekor qiladi | Tarif kodi, limit, narx, “to‘landi” degan da’vo |
| Do‘konni ochgan platforma admini | Do‘konda ega huquqi bilan ishlaydi. Ariza bermaydi | Support sessiyasi orqali kelgan tarif so‘rovi |
| Tarif operatori | Alohida ruxsat bilan grant, uzaytirish, rad etish va override | Eskirgan versiya, takroriy so‘rov |
| Worker | Hisob, xabar va solishtirish. Grant bermaydi | Job ichidagi tenant ID. Tenant outbox yozuvidan olinadi |
| Telegram | Faqat xabar tashiydi. Tarif bermaydi | Callback tanasi, bot havolasi, chat ID |
| `tezroq_api`, `tezroq_worker` | RLS va tor GRANT doirasida | Tenant konteksti o‘rnatilmagan so‘rov |
| `tezroq_migrate` | Rejim va operator ruxsatini boshqaradi | — |

## Tahdidlar

| ID | Tahdid | Hozirgi holat | Nazorat | Qabul testi | Vazifa |
| --- | --- | --- | --- | --- | --- |
| P01 | IDOR: boshqa do‘kon tarifi, arizasi yoki hisobini o‘qish yoki o‘zgartirish | Tenant jadvallarida RLS va FORCE bor. Seller handlerlari do‘konni sessiya bilan solishtiradi | Har bir yangi tenant jadvalida RLS, FORCE va tenantli tashqi kalit. Begona ID uchun 404 | A do‘kon sessiyasi B do‘kon arizasini so‘raydi: 404. `tezroq_api` roli bilan bevosita SQL B qatorini ko‘rmaydi va yozmaydi | KHA-174, KHA-176 |
| P02 | Mass assignment: so‘rovga `plan`, `limit`, `status`, `price` yoki `paid` qo‘shish | Dekoderlar noma’lum maydonni rad etadi | Ariza faqat so‘ralgan tarif kodi, kontakt, izoh va rozilikni oladi. Holat va limitni server qo‘yadi | Qo‘shimcha `limit`, `status` va `paid` maydonlari 4xx qaytaradi, bazada qator paydo bo‘lmaydi | KHA-175, KHA-176 |
| P03 | CSRF: begona sayt ega nomidan ariza yoki grant yuboradi | `SameSite` cookie va aniq `Origin` tekshiruvi, 403 `INVALID_ORIGIN` | Har bir yangi yozuvchi endpoint mavjud `Origin` tekshiruvidan o‘tadi. GET holatni o‘zgartirmaydi | `Origin` yo‘q yoki begona: 403 va audit yozuvisiz. Ariza va grant uchun alohida test | KHA-176, KHA-177 |
| P04 | Arizani takrorlash yoki parallel yuborish | Checkoutda idempotentlik kaliti bor, ariza hali yo‘q | Bitta do‘konda bitta faol arizani noyob indeks ta’minlaydi. Bir xil kalit oldingi natijani qaytaradi | Parallel 10 so‘rov bitta ariza yaratadi. Shu kalit bilan boshqa tana 409 qaytaradi | KHA-176 |
| P05 | Grantni takrorlash yoki ikki operatorning parallel tasdig‘i | Mexanizm yo‘q | Ariza va grant versiyasi bo‘yicha CAS, idempotentlik kaliti, kesishadigan faol davrga baza cheklovi | Ikki parallel tasdiq: bittasi o‘tadi, ikkinchisi 409. Faol grant bitta | KHA-174, KHA-177 |
| P06 | Boshqa bot konteksti: A botining callback yoki `initData` qiymati B do‘konida ishlatiladi | Webhook bot havolasi bo‘yicha ajratiladi, `initData` o‘sha bot kaliti bilan tekshiriladi | Tarif Telegram orqali o‘zgarmaydi. Kvota do‘konni botdan aniqlangan server kontekstidan oladi | A boti `initData` si B do‘konida rad etiladi va B hisobi o‘zgarmaydi. Tarif nomli soxta callback amal bajarmaydi | KHA-175, KHA-183 |
| P07 | Vakolat oshirish: xodim, ega yoki oddiy platforma admini o‘ziga tarif beradi | `plan.manage` faqat egada. Operator API admin bo‘lmaganga 404 qaytaradi | Grant faqat alohida tarif ruxsati bilan. Ruxsatni faqat texnik xizmat roli beradi. Handler va baza funksiyasi ikkalasi tekshiradi | Ega, xodim va ruxsatsiz admin grant so‘raydi: rad. `tezroq_api` jadvalga bevosita grant yoza olmaydi | KHA-177 |
| P08 | Support sessiyasi orqali ega nomidan ariza berish | Ochilgan do‘konda admin ega huquqini oladi, `Support` belgisi bor | Ariza endpointi `Support` belgili foydalanuvchini rad etadi | Support sessiyasi ariza yuboradi yoki bekor qiladi: 403, holat o‘zgarmaydi | KHA-176 |
| P09 | Race yoki TOCTOU: oxirgi joyga ikki parallel yaratish | Eski kvota do‘kon satrini qulflaydi. Yangi ko‘rsatkichlar uchun hisob yo‘q | Do‘kon va ko‘rsatkich bo‘yicha qulf olinadi, limit va foydalanish keyin o‘qiladi, yaratish shu tranzaksiyada | 49/50 da ikki parallel mahsulot: bittasi 409. SKU, xodim, kategoriya, rasm va import uchun ham shu test | KHA-178 |
| P10 | Buyurtmada oxirgi joy uchun poyga yoki retry’ning ikki marta sanalishi | Checkout kaliti oldingi buyurtmani qaytaradi | Kvota oldingi buyurtma qidiruvidan keyin, zaxiradan oldin tekshiriladi. Hisob buyurtmalar jadvalidan olinadi, shuning uchun rollback uni ham qaytaradi | Oxirgi joyga ikki parallel checkout: bittasi o‘tadi. Timeoutdan keyingi retry hisobni oshirmaydi. Zaxira xatosi hisobni qaytaradi | KHA-179 |
| P11 | Tarif o‘zgarishi bilan yaratish o‘rtasidagi poyga | Mexanizm yo‘q | Grant versiya bilan o‘zgaradi. Yaratish limitni qulfdan keyin o‘qiydi | Pasaytirish va yaratish parallel: natija ketma-ket bajarilgan tartiblardan biriga teng | KHA-177, KHA-178 |
| P12 | Keshdagi vakolat: rol, sessiya yoki grant bekor bo‘lgach eski huquq ishlaydi | Rol va support vaqti har so‘rovda bazadan o‘qiladi | Vakolat amal tranzaksiyasida bazadan o‘qiladi. Muddat server vaqti bilan solishtiriladi | Rol olingan, chiqilgan, grant tugagan yoki operator ruxsati olingan: keyingi so‘rov rad etiladi | KHA-175, KHA-177 |
| P13 | Interfeysni aylanib o‘tish: yashirilgan amalni API, import yoki eski klient orqali bajarish | API amal ruxsatini mustaqil tekshiradi | API, worker, Telegram, checkout va import bitta resolverni chaqiradi. Noma’lum amal rad etiladi | Har bir yaratish yo‘li limit to‘lganda bevosita chaqiriladi: hammasi rad. Ro‘yxatda yo‘q amal ham rad | KHA-175, KHA-183 |
| P14 | Joyni aylanma yo‘l bilan egallash: variantni qayta yoqish, xodimni blokdan chiqarish, eski taklifni qabul qilish | Bu amallarda son limiti yo‘q | Joy egallaydigan har bir o‘tish yaratish kabi tekshiriladi | To‘la limitda qayta yoqish, blokdan chiqarish va arxivdan qaytarish (agar bo‘lsa) 409. Muddati o‘tgan taklif joy egallamaydi | KHA-178 |
| P15 | Fayl hajmini soxtalashtirish yoki begona faylni ulash | 10 MiB, piksel va format tekshiruvi bor. Bayt hajmi saqlanmaydi | Hajm yuklashdan oldin band qilinadi, server o‘lchagan bayt bilan yakunlanadi. Muddati o‘tgan band joy bo‘shatiladi | Kichik hajm e’lon qilib katta fayl yuborish rad etiladi. Uzilgan yuklash joyni bo‘shatadi. Begona media ulanmaydi | KHA-178 |
| P16 | Suiiste’mol: ariza spami | Ariza hali yo‘q | Bitta faol ariza, foydalanuvchi va do‘kon bo‘yicha so‘rov limiti, matn uzunligi cheklovi | Limitdan oshgan so‘rov 429. Yaratish va bekor qilishni takrorlash ham limitga tushadi | KHA-176 |
| P17 | Suiiste’mol: raqobatchi soxta buyurtmalar bilan Free kvotani tugatadi | Bitta xaridorda ko‘pi bilan 10 ta to‘lanmagan faol band. Ko‘p akkauntga qarshi himoya emas | Grace, 70/90/100 % xabar, blokdan keyin so‘rov qoldirish. Operator sabab bilan audit qilingan tuzatish kiritadi | Tuzatish hisobni kamaytiradi va auditda ko‘rinadi. Ega yoki xodim uni chaqira olmaydi. Bekor qilish hisobni o‘zi qaytarmaydi | KHA-179, KHA-181 |
| P18 | Shaxsiy ma’lumot: kontakt log, outbox, xabar yoki begona operatorga chiqadi | Audit triggeri faqat ruxsat etilgan maydonlarni yozadi. Outbox faqat hodisa turi va ID ni saqlaydi | Kontakt faqat ega va tarif operatoriga ko‘rinadi. Log, audit va hodisada faqat ariza ID si | Belgili kontakt bilan ariza yaratiladi: qiymat log, audit, outbox va xabar matnida topilmaydi | KHA-176, KHA-181 |
| P19 | Kontaktning keraksiz uzoq saqlanishi yoki roziliksiz olinishi | Ariza hali yo‘q | Rozilik vaqti va matn versiyasi majburiy. Yopilgan ariza kontakti belgilangan muddatdan keyin o‘chiriladi | Roziliksiz ariza 422. Muddatdan keyin kontakt bo‘sh, ariza holati va audit bor | KHA-176, KHA-182 |
| P20 | Pasaytirish eski majburiyat yoki ma’lumotni buzadi | Eski kvotada mavjud yozuvlar saqlanadi | Faqat yangi yaratish bloklanadi. Eski buyurtma, refund, eksport va chat tarifni tekshirmaydi | Limitdan oshgan do‘kon Free’ga tushadi: hech narsa o‘chmaydi. To‘langan eski buyurtma topshiriladi, refund va eksport ishlaydi | KHA-179, KHA-183 |
| P21 | Grace yoki oylik hisobni tarif, vaqt mintaqasi yoki soat orqali yangilash | Eski oylik kvota do‘kon vaqt mintaqasini ishlatadi | Oy `Asia/Tashkent` va baza vaqti bilan aniqlanadi. Oyda bitta grace yozuvi | 31-yanvar 23:59 va 1-fevral 00:00 alohida oyga tushadi. Tarif yoki mintaqa o‘zgarishi hisob va grace’ni yangilamaydi | KHA-179 |
| P22 | Audit yo‘qoladi yoki o‘zgartiriladi | API roli audit jadvaliga bevosita kira olmaydi. Ijrochisiz yozuv auditga tushmaydi | Grant va override ijrochi hamda sababsiz saqlanmaydi. Tarix faqat qo‘shiladi | Sababsiz yoki ijrochisiz grant rad etiladi. API roli tarixni o‘zgartira va o‘chira olmaydi | KHA-174, KHA-177 |
| P23 | Soxta to‘lov da’vosi yoki grantning tushum sifatida hisoblanishi | Platforma obunasi to‘lovi yo‘q | API’da to‘lov holati yo‘q. Grant moliya jadvallariga yozmaydi, panel MRR ko‘rsatmaydi | `paid` maydoni rad etiladi. Grantdan keyin moliya jadvallari va hisobotlar o‘zgarmaydi | KHA-177, KHA-182 |
| P24 | Resolver yoki hisob xatosi: tekin yuqori tarif yoki savdoning to‘xtashi | Mexanizm yo‘q | `enforce` da xato yangi amalni to‘xtatadi va tarifni oshirmaydi. `off` va `shadow` savdoni bloklamaydi | Uch rejimda sun’iy xato: `enforce` yaratishni rad etadi, `shadow` buyurtmani o‘tkazadi, eski buyurtma hammasida yakunlanadi | KHA-175, KHA-179 |
| P25 | Xaridor javobidan do‘kon tarifi yoki hisobi bilinadi | Do‘kon yopilganda umumiy `STORE_CLOSED` qaytadi | Xaridorga umumiy javob va so‘rov qoldirish yo‘li beriladi | Javob tanasi va sarlavhalarida tarif, limit va hisob yo‘q | KHA-175, KHA-179 |
| P26 | Override xavfsizlik cheklovi yoki tenant chegarasini oshiradi | Operator mahsulot limitlarini 0 dan 1 000 000 gacha qo‘yadi | Override faqat ma’lum ko‘rsatkich, yuqori chegara, sabab va tugash vaqti bilan. Xavfsizlik cheklovi keyin qo‘llanadi | Noma’lum ko‘rsatkich, chegaradan katta qiymat va muddatsiz override rad etiladi. Import baribir 100 qatordan oshmaydi | KHA-177 |
| P27 | Migratsiya yoki orqaga qaytarish grantni yo‘qotadi yoki ishlayotgan do‘konni to‘xtatadi | Migratsiya qoidalari [hujjatda](migrations.md) | Qo‘shimcha migratsiya, dry-run, takrorlansa xavfsiz backfill, standart `off` rejimi | Bo‘sh va to‘la bazada yuqoriga hamda pastga o‘tish. Ikki marta backfill bitta Free beradi. `off` da mavjud testlar o‘zgarmaydi | KHA-174 |

## Qoldiq xavf

- P17 to‘liq yopilmaydi: ko‘p Telegram akkaunti bilan soxta buyurtma berish mumkin. `enforce` dan oldin `shadow` dagi haqiqiy hisobni ko‘rib chiqing.
- Tarif operatori noto‘g‘ri do‘konga grant berishi mumkin. Tasdiqlash oynasi, sabab va audit xavfni kamaytiradi. Ikkinchi odam tasdig‘i V1 ga kirmaydi.
- `tezroq_migrate` hamma narsani o‘zgartira oladi. Unga kirish infratuzilma nazoratida.
