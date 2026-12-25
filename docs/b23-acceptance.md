# B23 — yakuniy qabul sinovi

## G01. Do‘konni ochish

`tests/opening-matrix.spec.ts` 320, 360, 390, 430, 768, 1024 va 1440 px × 2 til × 2 mavzu (28 kombinatsiya) bo‘yicha to‘rtta qadamni, fokus, yangilash, orqaga qaytish va to‘g‘ridan-to‘g‘ri panel yo‘liga kirishni sinaydi. Mobil ekranlarda butun hujjatning gorizontal sig‘ishi, desktopda alohida scroll hududi ham tekshiriladi. Playwright yo‘naltirilgan API javoblaridan foydalanadi; PostgreSQL testlari haqiqiy serverni alohida tasdiqlaydi.

`opening-draft.spec.ts`, `opening.spec.ts`, `store-setup.spec.ts`, `store-bot.spec.ts` va `sign-in.spec.ts`: qoralamani qayta ochish, uzilish, saqlash xatosi, ikki qurilma, takroriy bosish, Telegramdan qaytish, egasi/xodim, eski do‘konlar, band bot va panelga erta kirish holatlari. `database/launch_test.go`, onboarding, bot owner va managed bot testlari haqiqiy PostgreSQL tranzaksiyalarida ruxsatlarni, bir martalik ishga tushirish va izolyatsiyani sinaydi. Yangi do‘konda Telegram menyusi tayyor va webhook ishlaydigan bo‘lmaguncha ishga tushirish tugmasi faol bo‘lmaydi.

### Real sotuvchilar bilan pilot o‘lchovi (hali bajarilmagan)

- Boshlanish: ro‘yxatdan o‘tgan egasining “Do‘kon ochish” birinchi qadami serverda qoralama ID bilan ochilgan vaqt. Yakun: haqiqiy ishga tushirish yozuvining birinchi `launched_at` qiymati. Takroriy bosish va qayta ochish bitta oqim hisoblanadi.
- Bir xil 5–10 yangi, haqiqiy do‘konlardan ruxsat bilan ishtirok etish so‘raladi; eski do‘kon, xodim, test va demo akkauntlar kiritilmaydi. Birinchi sessiyada hamda 24 soat ichida yakunlash alohida o‘lchanadi. Vaqt medianasi va 90-persentili, to‘xtagan qadam, yordam kerak bo‘lganlar va sabablar yoziladi; shaxsiy ma’lumotlar hisobotga chiqmaydi.
- Maqsad: mustaqil ochish medianasi 3–5 daqiqa, yakunlaganlar ulushi kamida 80%. Formula: tanlangan muddat ichida haqiqatan ochilgan yagona do‘konlar / boshlagan yagona do‘konlar × 100. Kuzatilgan haqiqiy natija yo‘q. Avtomatik test tezligi bu biznes metrikaning o‘rnini bosmaydi.

G01 mahalliy natijasi: 197 Chromium sinovidan 194 tasi birinchi to‘liq urinishda o‘tdi; 3 tasi yangilangan tugma/variant matnlarini eski nom bilan izlagan edi. Uchtasi tuzatilgach alohida muvaffaqiyatli takrorlandi. 28/28 ekran-til-mavzu kombinatsiyasi (har birida 4 qadam) o‘tdi. Haqiqiy PostgreSQL 17 onboarding/launch/bot owner/managed bot va launch migratsiya sinovlari 21.860 s da o‘tdi. Modul chegarasi testi ham tuzatildi: savdo siyosati sozlamani do‘kon modulidan yangilaydi; checkout faqat tasdiqlangan sozlamadan foydalanadi. Pilot real odamlar va tarmoqda hali bajarilmagan.
