# B23 — yakuniy qabul sinovi

## G01. Do‘konni ochish

`tests/opening-matrix.spec.ts` 320, 360, 390, 430, 768, 1024 va 1440 px × 2 til × 2 mavzu (28 kombinatsiya) bo‘yicha to‘rtta qadamni, fokus, yangilash, orqaga qaytish va to‘g‘ridan-to‘g‘ri panel yo‘liga kirishni sinaydi. Mobil ekranlarda butun hujjatning gorizontal sig‘ishi, desktopda alohida scroll hududi ham tekshiriladi. Playwright yo‘naltirilgan API javoblaridan foydalanadi; PostgreSQL testlari haqiqiy serverni alohida tasdiqlaydi.

`opening-draft.spec.ts`, `opening.spec.ts`, `store-setup.spec.ts`, `store-bot.spec.ts` va `sign-in.spec.ts`: qoralamani qayta ochish, uzilish, saqlash xatosi, ikki qurilma, takroriy bosish, Telegramdan qaytish, egasi/xodim, eski do‘konlar, band bot va panelga erta kirish holatlari. `database/launch_test.go`, onboarding, bot owner va managed bot testlari haqiqiy PostgreSQL tranzaksiyalarida ruxsatlarni, bir martalik ishga tushirish va izolyatsiyani sinaydi. Yangi do‘konda Telegram menyusi tayyor va webhook ishlaydigan bo‘lmaguncha ishga tushirish tugmasi faol bo‘lmaydi.

### Real sotuvchilar bilan pilot o‘lchovi (hali bajarilmagan)

- Boshlanish: ro‘yxatdan o‘tgan egasining “Do‘kon ochish” birinchi qadami serverda qoralama ID bilan ochilgan vaqt. Yakun: haqiqiy ishga tushirish yozuvining birinchi `launched_at` qiymati. Takroriy bosish va qayta ochish bitta oqim hisoblanadi.
- Bir xil 5–10 yangi, haqiqiy do‘konlardan ruxsat bilan ishtirok etish so‘raladi; eski do‘kon, xodim, test va demo akkauntlar kiritilmaydi. Birinchi sessiyada hamda 24 soat ichida yakunlash alohida o‘lchanadi. Vaqt medianasi va 90-persentili, to‘xtagan qadam, yordam kerak bo‘lganlar va sabablar yoziladi; shaxsiy ma’lumotlar hisobotga chiqmaydi.
- Maqsad: mustaqil ochish medianasi 3–5 daqiqa, yakunlaganlar ulushi kamida 80%. Formula: tanlangan muddat ichida haqiqatan ochilgan yagona do‘konlar / boshlagan yagona do‘konlar × 100. Kuzatilgan haqiqiy natija yo‘q. Avtomatik test tezligi bu biznes metrikaning o‘rnini bosmaydi.

G01 mahalliy natijasi: 197 Chromium sinovidan 194 tasi birinchi to‘liq urinishda o‘tdi; 3 tasi yangilangan tugma/variant matnlarini eski nom bilan izlagan edi. Uchtasi tuzatilgach alohida muvaffaqiyatli takrorlandi. 28/28 ekran-til-mavzu kombinatsiyasi (har birida 4 qadam) o‘tdi. Haqiqiy PostgreSQL 17 onboarding/launch/bot owner/managed bot va launch migratsiya sinovlari 21.860 s da o‘tdi. Modul chegarasi testi ham tuzatildi: savdo siyosati sozlamani do‘kon modulidan yangilaydi; checkout faqat tasdiqlangan sozlamadan foydalanadi. Pilot real odamlar va tarmoqda hali bajarilmagan.

## G02. Birinchi savdo

`database/launch_test.go`: haqiqiy API, PostgreSQL va imzolangan Telegram Mini App sessiyasi; Telegram tashqi tarmog‘i faqat lokal fake transport bilan almashtiriladi. Do‘kon sinov buyurtmasisiz ochiladi; Oq M futbolka 85 000 so‘m, 5 dona, kod avtomatik, shtrix-kod NULL. Preview zaxirani band qilmaydi. Bitta takrorlangan checkout bitta buyurtma va 5/1/4 qoldiqni beradi. Tasdiqlash, tayyorlash, topshirishdan keyin 4/0/4; to‘lovgacha 85 000 so‘m savdo, tushum 0, qarz 85 000; qo‘lda naqd qayd va takroriy so‘rovdan keyin bitta tushum 85 000, qarz 0. Xaridor tarixi, sotuvchi buyurtmasi, dashboard va kunlik hisobot bir xil; hisobot jurnal ogohlantirishsiz. Telegram uchun tasdiq va tayyor bildirishnomalari bir marta navbatga qo‘yiladi. Xaridor API javobida SKU/shtrix-kod yo‘q. 33.401 s mahalliy PostgreSQL sinovi muvaffaqiyatli o‘tdi.

Savatni bo‘shatish va tarixda ko‘rsatish uchun `tests/order.spec.ts` (product link to a confirmed order in the history), odatiy sotuvchi ekranlarida kodni yashirish uchun `tests/product-codes.spec.ts` hamda `tests/daily-workspace.spec.ts` (daily pages show no product codes); haqiqiy DB savdosi bilan qiymat va holatlar alohida tekshiriladi. Qo‘shimcha konfiguratsiyalar: `database/questions_test.go`, `sales_policy_test.go`, `sales_state_test.go`, `quote_test.go`, `atomic_order_test.go`, `checkout_test.go`, `payment_methods_test.go`, `chat_messages_test.go`. Real karta to‘lovi, jo‘natish, Telegram tarmog‘i yoki merchant pilot bajarilmagan.

## Migratsiya va orqaga qaytish

B23 migratsiyalari 113, 114, 116, 117, 119, 120, 121, 122 tartibida (`database/migrations`). Yangi kodni faqat barcha CI tekshiruvlari o‘tgandan keyin main’ga birlashtirish mumkin. Bu PR VPSga deploy qilmaydi; sinov bazalari disposable. Pilotdan oldin alohida DB backup va restore rehearsal, eski main release artefakti, migrator va dastur versiyasi mosligi tekshiriladi. Agar asl foydalanuvchi ma’lumotlari yoki savdo paydo bo‘lsa, ustun/jadval o‘chiradigan Down migratsiyalarni shunchaki avtomatik ishlatmang: ishga tushirishni to‘xtatib, tasdiqlangan backup va yozuvlar mosligini tekshiring, forward fix afzal. Mijozsiz test bazasida migratsiya rollback sinovlari qo‘llanadi. Real savdo ma’lumotini tiklash yoki o‘chirish bu ishga kirmaydi.
