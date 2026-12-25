# P7 · Pilotga kirish shartlari (KHA-164)

2026-12-25. Tekshirilgan asos: integration/b21-v2.2
`7786d9c8e1c6b0286b2677642607423774af4412`. Bu haqiqiy sotuvchini
tasdiqlash yoki savdoni nashr etish emas. Tekshiruv faqat yopiq
sintetik testlar va mavjud dastur orqali bajarildi.

## Texnik sinovlar

| Qabul mezoni | Dalil | Holat |
| --- | --- | --- |
| A04 | `checkSalesPolicy`: cash advance, tayyor bo‘lmagan transfer va CLICK; qoralama saqlanadi, faollashtirish 422, faol avvalgi versiya ishlaydi | Real PG/race, KHA-163 uch konfiguratsiyada o‘tdi |
| A29 | `checkBotOwner`: bot sozlanmaganida 503, vakolatsiz amallar 401/403/404, transport chaqiruvlari 0; `checkSalesPolicy` va `TestProductionRejectsSignedTestCallbacks`: CLICK sotilmaydi va production callback yo‘q | O‘tdi, faqat soxta transport |
| B05 | `checkSalesState`: so‘rovni oladi, yangi checkout/tijorat taklifi/to‘lov yaratilmaydi; pul va ombor hashi saqlanadi | Real PG/race uch konfiguratsiyada o‘tdi |
| D20 | `checkBotOwner`: mavjud test bot, imzolangan Mini App, 249 000 so‘m naqd va olib ketish; bitta bron, bitta fizik chiqim, bitta tushum | Real PG/race uch konfiguratsiyada o‘tdi, haqiqiy to‘lov emas |
| D23/D24/D19/D18/A24/A28/C13/C14 | [P7 izolyatsiya hisobotidagi aniq testlar](b21-p7-finance-isolation.md) | O‘tdi, to‘liq yakuniy CI alohida |

KHA-162: 360/390/1440 piksel, UZ/RU, birinchi sozlash, xaridor
buyurtmasi, taklif, avans va topshirish. Barcha qayta sinovlar va yakuniy
26 holat o‘tgan. Bu Android/iOS Telegram qurilmasidagi haqiqiy sinov emas.

## Birinchi haqiqiy pilot: faqat tanlangan yo‘l bo‘yicha

Boshlang‘ich pilot tayyor mahsulot + naqd + olib ketish + mavjud bot.
Bunda transfer, CLICK, tashqi kuryer yoki avtomatik bot tayyor bo‘lishi
shart emas; ular yopiq qoladi. Real so‘rov-only rejim ham alohida
huquqiy va maxfiylik tekshiruvidan ozod emas.

| §19 sharti | Hozirgi dalil | Real pilot uchun nima kerak |
| --- | --- | --- |
| Tijoratchining roli va sotuvchi maqomi | Noma’lum, sinov fixture yuridik shaxs emas | Egadan haqiqiy huquqiy rol, sotuvchi toifasi, ruxsat/tatbiq doirasi bo‘yicha mahalliy mutaxassis tasdig‘i |
| Sotuvchi va xaridor ofertasi, maxfiylik | UI va API `seller_terms` ni **tekshirilmagan** deb ko‘rsatadi; ma’lumotlar ilovada avtomatik tasdiqlanmaydi | Yetkaziladigan mahsulot, narx, jalb etilgan tomon, to‘lov/topshirish, qaytarish, aloqa va tegishli ma’lumotlardan foydalanish bo‘yicha haqiqiy ko‘rinadigan hujjat |
| Naqd va fiskal hujjat | Sintetik jurnal kirimi fiskal chek emas; tizim tasdiqlangan tushum va chek dalilini ajratadi | Egadan xodimning naqd qabul qilish vakolati va tegishli fiskal hujjat qanday yuborilishi tekshiriladi |
| Hisob rekviziti | Sintetik bank fixture haqiqiy bank tasdig‘i emas. Boshlang‘ich naqd yo‘lga bank o‘tkazmasi yoqilmaydi | Transfer yoqilsa sotuvchining maqomiga mos haqiqiy hisob, rekvizit, tekshiruvchi va alohida fiskal oqim |
| Faol integratsiya | Mavjud botning fake transport testi; CLICK va boshqa xizmatlar real testdan o‘tmagan | Telegram bot egasi, token mas’uli, private HTTPS staging, mobil Mini App; boshqa xizmatlar faqat shartnoma, tarif/hudud va operatsion sinov bilan |
| Filial, mas’ul, bron, muddat, qaytarish | Defaultlar va o‘zgargan versiyalar, naqd/transfer/avans, pickup/kuryer, qaytarish bo‘yicha real PG sinovi | Haqiqiy do‘konning ish vaqti, manzili, mas’ul, ombor zaxirasi, tanlangan muddatlar va qaytarish siyosati |
| Release, himoya va tiklash | KHA-163 aniq testlari va oldingi UI/regressiyalar o‘tdi | To‘liq birlashgan CI; haqiqiy staging, zaxira/restore, kalitlar va orqaga qaytish gate tekshiriladi |
| Egasi savdoni ochish qarori | Yopiq sintetik sinov muvaffaqiyatli. Haqiqiy sotuvchi va ochish qarori olinmagan | Egasi yakuniy real yo‘lni ko‘rib, ayni do‘kon va konfiguratsiyada alohida tasdiqlaydi |

Rasmiy asoslar (2026-12-25 tekshirildi): [O‘RQ-792 Elektron tijorat
to‘g‘risida, 22–23-moddalar](https://www.lex.uz/uz/docs/-6213382).
Hisob-kitob usullari, maqomga mos alohida hisob va fiskal hujjat jarayoni
uchun manba. Aynan qaysi talab tatbiq etilishi sotuvchi/operatordan kelib
chiqadi; ushbu checklist yuridik xulosa emas. Mijoz yuklagan chek rasmi
yoki tizimdagi kirim fiskal hujjatning o‘rnini avtomatik bosmaydi.

## Ochish qarori

**Dasturiy yopiq rehearsal: GO. Haqiqiy nashr/pilot: NO-GO hozircha.**
Bu platforma readiness bahosi; haqiqiy egadan olingan rozilik emas.
Egasi uchun dalil shakli: ichki do‘kon ID, savdo yo‘li, konfiguratsiya
versiyasi, tekshirilgan hujjatlarning faqat xavfsiz havolasi yoki ref,
mas’ul, sana, tasdiq/rad va keyingi qadam. Pasport, token, chek rasmi va
bank ma’lumotlarini ushbu repo yoki analitikaga joylamang. Ochish actor'i
va versiyasi `sales_states` da yoziladi, lekin huquqiy tekshiruvni
tasdiqlamaydi.

Real sotuvchi, hujjatlar va ochish qarori olinmaguncha actual pilot
metrikalari nol kuzatuv sifatida qoladi. Test natijasi biznesdan kelgan
buyurtma sifatida sanalmaydi. Deploy qilinmaydi.

## UI tekshiruvi

UZ/RU sotuvchi ekranida maqom, oferta, maxfiylik, fiskal hujjat va
to‘lov hisobini ilova tekshirmagani aniq ko‘rsatiladi. Faqat so‘rovni
ochish oynasida tegishli sotuvchi/maxfiylik ogohlantirishi bor, to‘lov
hujjatini so‘ramaydi. Buyurtmani ochish qo‘shimcha fiskal/hisob
ogohlantirishini ko‘rsatadi; bekor qilish serverga hech narsa yubormaydi.
Amaldagi holat va server ruxsati o‘zgarmadi; egasining ochish amali
avvalgidek actor va versiya bilan qayd qilinadi.

Yakuniy Chromium 55/55 PASS (2.3 min: sales state, store bot, setup),
390px RU screenshot qayta sinovi 1/1 PASS (5.7 s), ko‘rinish tekshirildi,
overflow 0. Lint 179, format 176, TypeScript va web build PASS.
