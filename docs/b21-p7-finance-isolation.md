# P7 · Pul, ombor, tenant va qayta tiklash sinovlari (KHA-163)

2026-yil 25-dekabr. Izolyatsiyalangan PostgreSQL 17, soxta mijozlar,
soxta provayderlar. Jonli do‘kon, provayder, kuryer yoki hisobga murojaat
qilinmadi. Avvalgi shartlar va v2.2 qoidalari saqlanadi.

## Qabul mezonlari va tekshiriladigan invariantlar

| ID | Bajariladigan sinov |
| --- | --- |
| D23 | `checkReceipts`: asl muddat o‘tganida rad sanasidan 1 soat, qaytarilgan voqea muddatni uzaytirmaydi; asl muddat >1 soat bo‘lsa u saqlanadi. Takroriy imkoniyat faqat yozilgan sotuvchi qarori. `checkSalesState`: individual 24h bron ham o‘sha qoidada. |
| D24 | `checkSalesState`: avans va to‘liq individual transfer 24 soat; 16 daqiqadan keyin ham ochiq, muddati tugaganda to‘lanmagan buyurtma bekor va bron bo‘sh. |
| D19 | `checkReceipts`: oxirgi birlik boshqa buyurtmaga ajratilganidan keyin tasdiqlangan kech tushum bir marta yoziladi, eski buyurtma tiklanmaydi va yangi bron olmaydi. |
| D18 | `checkAtomicOrder`: besh dona sotuv, bittasining qaytarish miqdori va summasi, takror kelgan fizik qabul faqat bitta birlik; shikastlangan alohida qaytish zaxiraga qo‘shilmaydi. |
| A24 | `checkReceipts` va `checkChatStores`: ikki alohida egali do‘kon, bitta Telegram hisob ikki do‘konda; cheklar, taklif, chat, koordinata va kontakt boshqa do‘kon orqali ko‘rinmaydi. |
| A28 | `checkReceipts` va `checkAtomicOrder`: vakolatsiz to‘lov/qaytarish 403, auditning faqat xavfsiz amali/xato kodi, pul holati o‘zgarmaydi. |
| C13 | `TestProductionRejectsSignedTestCallbacks`: soxta Sandbox HMAC va CLICK imzolangan haqiqiy formatdagi sinov xabarlari production konfiguratsiya-routerida 404, request ID va status loglandi; maxfiy kod/ID loglanmadi. Production ishga tushishi test sozlamasini rad etadi; lokalda bu fixture haqiqiy. `checkBotOwner`: test checkout jonli jadval faktlarini yozmaydi; test tugagandagina oddiy buyurtma. |
| C14 | `checkSalesPolicy`: mavjud biznes faktlari bor paytda sozlama yangi versiyaga o‘zgartiriladi va avvalgi versiya tiklanadi. 20 jadval/view to‘liq mazmunining deterministik xeshi ikkala tenant uchun bir xil. |

C13 API/race PASS: 1.143 s, production konfiguratsiyasi ham tekshirildi.
Test C14 real PostgreSQL/race PASS: 27.167 s; 4-versiya 6 sifatida qayta
tiklandi, 10 faol bron, 5 haqiqiy formatdagi sintetik tushum, 2 topshirish,
2 qaytarish mavjudligi tasdiqlandi; barcha 20 fakt manbasi o‘zgarmadi.
Bu sinov biznes sozlamasini tiklash; eski server binariga qaytish emas.

## Release xavfsizligi

P7 sinovlari haqiqiy savdoni yoqish huquqini bermaydi. Quyidagilar
rollback preflight uchun majburiy:

1. Savdoga yangi kirishni to‘xtatadigan, **eski binar ham tushunadigan**
   tashqi ingress/maintenance gate isbotlanishi kerak. Eski binarning
   sozlama/policy, tester, qoralama katalog yoki nofaol variantlarni
   to‘g‘ri bloklashiga ishonib bo‘lmaydi.
2. Hisob, to‘lov dalili, bron, kuryer, qaytarish va majburiyatlarni
   o‘chirmaslik; hisoblashni quyidan o‘zgartirmaslik. Faol test sessiyalar
   yakunlanadi; provayderning noaniq operatsiyasi solishtiriladi.
3. Schema Down faqat bo‘sh sintetik DB testidan o‘tgani real ma’lumot
   saqlanishini anglatmaydi. 099 migratsiya fakt satrlari mavjud bo‘lsa
   Down'ni rad etadi. Snapshot va tiklanish mustaqil rehearsal talab qiladi.
4. Oldingi binar gate/majburiyatlar bilan mos kelishi isbotlanmagan bo‘lsa,
   **forward-fix** (yangi mos tuzatish) yo‘li qo‘llanadi. Hech qanday
   avtomatik destructive downgrade yoki eski ma’lumotning ustiga yozish yo‘q.
5. To‘liq birlashgan yakuniy CI, relizning actual staging/owner sinovi,
   yuridik va provayder tayyorligi alohida darvozalar.

## Umumiy DB sinovida topilgan nuqson

Birinchi 10 daqiqalik umumiy DB sinovi katta 10k yozuvli fixture va
parallel brauzer yukida timeout bo‘ldi. 30 daqiqalik takror 820.794
soniyada tugadi: boshqa konfiguratsiyalar va D23/D24/D19/D18/A24/A28
asosiy tekshiruvlari o‘tdi, lekin kiyim-kechak `chat_stores/api_role`
sinovi 2 o‘rniga 1 navbatga qo‘yilgan faktni topdi. Buni o'tdi deb
hisoblamaymiz. Hech qanday haqiqiy xabar yo‘qolmadi: bu sintetik sinov.

Sabab: dastlab global identifikatorni tranzaksiyadan tashqarida o‘qigan
parallel materializatorlar barchasi bir xil navbat boshiga duch kelishi
mumkin. Band satrni o‘tkazib yuborganda boshqa tayyor satrga o‘tolmaydi.
100-migratsiya identifikatorni ayni tranzaksiyada `FOR UPDATE SKIP LOCKED`
bilan tanlaydi, keyin aynan shu tenantga scope o‘rnatadi. Xabar va uning
handled belgisi bitta tranzaksiyada saqlanadi. Bloklangan navbat boshidan
keyingi tayyor faktni topish sinovi, parallel 3 worker va ikki tenant
izolyatsiyasi `chat_stores_test.go` da. 100 Down funksiyani qaytaradi,
faktlarga tegmaydi; 099 Down band faktlar bo‘lsa rad etiladi.

Online DDL tekshiruvi stagingdagi 099 indeksini oddiy `CREATE INDEX`
bilan yaratishiga qarshi chiqdi. Uni 101 mustaqil Goose NO TRANSACTION
migratsiyasiga `CREATE INDEX CONCURRENTLY IF NOT EXISTS` sifatida ko‘chirdik;
099 jadval/funksiyalar yaratilishi tranzaksiyada qoladi. Productionga
chiqmagan integration migratsiyasi; oldin sintetik DBda yaratilgan
xuddi shu indeks mavjud bo‘lsa 101 takror yaratmaydi. 14 ops sinovi PASS;
guard qoidasi o‘zgartirilmagan.

**Yakuniy natijalar.** 100 claim tuzatishi bilan uch konfiguratsiyada
DB/race (chat stores, bot owner, policy, sales state, atomic order, receipts,
CLICK mock va prerequisite rollar) PASS **200.429 s**. D23, D24, D19, D18,
A24, A28 shu real DB qayta sinovida o‘tdi. Online indeks 101 bilan yakuniy
aniq kodda uch konfiguratsiyada chat stores (API va RLS siz) va C14
policy qayta sinovi PASS **35.195 s**. Barcha konfiguratsiyada C14 bir xil
20 manba xeshi; parallel navbat va band bosh satr regressionlari o‘tdi.
Yakuniy rollback/migration sinovlari (7 test, shu jumladan mavjud faktli
100 Down, 099 destructive Down rad etilishi, qayta Up) PASS **42.119 s**.
Go generate/vet, barcha internal/apps/tests race, 14 ops testlari PASS.
Full integratsiyalashgan CI hali yakuniy reliz darvozasi; bu hisobot
haqiqiy savdo yoki tashqi xizmatlarni avtomatik yoqmaydi.
