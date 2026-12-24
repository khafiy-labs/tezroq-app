# Tijoratchi · Savdo yadrosi

**Yagona mahsulot va texnik spetsifikatsiya · 2.2 · 24-dekabr 2026**

**Maqsad.** Do‘kon ochish, xaridni rasmiylashtirish, tovarni topshirish va pulni qaytarish uchun yagona qoidalar. Mahsulot nomi **Tijoratchi**, repozitoriy **tezroq-app**. Ushbu tahrir v2.1 asosida tayyorlandi. Hujjat versiyasi 2.2, V1 va V2 esa mahsulotni chiqarish bosqichlari.

**Birinchi ishlaydigan savdo yo‘li** — tayyor mahsulot → savat → vaqtli bron → sotuvchi tasdig‘i → do‘kondan olib ketish → naqd tushum va topshirishni qayd etish → yakun. Telegram uchun avval mavjud bot ulanadi. Ushbu yo‘l yopiq sinovdan o‘tishi keyingi imkoniyatlarni ochish mezonidir.

### v2.2 dagi o‘zgarishlar

| O‘zgarish | Bo‘lim | Qoidaga ta’siri |
|---|---|---|
| Hujjatlar ustuvorligi | [1](#s1) | Mahsulot qoidalarida ushbu hujjat ustun. Texnik qoidalar uchun `docs/core.md` amal qiladi |
| Mavjud jadvallar va modullar | [13](#s13) | Qoidalarga moslari saqlanadi, mos kelmaganlari o‘zgartiriladi |
| Rad etilgan dalilni qayta yuborish | [7](#s7), [9](#s9), [10](#s10) | Tushum yo‘qligi aniqlansa, bir marta 1 soat beriladi. Asl muddat uzoqroq bo‘lsa, o‘sha muddat amal qiladi |
| Individual ish uchun oldindan to‘lov | [9](#s9) | Avans va to‘liq oldindan to‘lovning boshlang‘ich muddati 24 soat |
| V1 chegarasi | [16](#s16) | P0–P7. CLICK va tashqi kuryer V1 uchun shart emas |
| Qabul sinovlari | [17](#s17) | D23 va D24 qo‘shildi. Jami 84 ta sinov |

### v2.1 dagi qarorlar

| Qaror | Asosiy bo‘lim | Qabul sinovlari |
|---|---|---|
| Egaga bitta do‘kon, boshqa do‘konlarda xodim sifatida ishlash mumkin | [2](#s2), [13](#s13) | D01–D02, A24 |
| Yagona API va xizmatlarning barqaror identifikatorlari | [6](#s6), [15](#s15) | C01–C03, D03 |
| Savat bilan birga bron, chiqim faqat jismoniy topshirishda | [9](#s9), [16](#s16) | A08, A27, D04–D05, D12–D13 |
| Sotuvchi o‘zgartiradigan oltita muddat va kechikkan to‘lov tartibi | [9](#s9) | D05–D11, D19 |
| “Ikkala usul”da faqat maslahat, tijorat taklifi “Avval kelishish”da | [2](#s2), [8](#s8) | C16, D14 |
| Avans butun so‘mda, kam yoki ko‘p kelgan pul aniq qayd etiladi | [10](#s10) | C09–C10, D15–D18 |
| Dastlab bitta to‘liq yo‘l, avtomatik bot va yangi xizmatlar keyin | [5](#s5), [16](#s16) | D20–D22 |

**Hujjatdan foydalanish.** 1–14-bo‘limlarda maqsadli qoidalar, 15-bo‘limda kod bilan farqlar, 16–19-bo‘limlarda chiqarish tartibi, sinovlar va pilot mezonlari berilgan. Barcha imkoniyatlar birinchi chiqarilishga kirmaydi. Aniq hajmni [16-bo‘lim](#s16) belgilaydi.

**Mundarija**

1. [Asosiy qarorlar](#s1)
2. [Sotuvchini ro‘yxatdan o‘tkazish](#s2)
3. [Moslashtirilgan panel va savdoni ochish](#s3)
4. [Savdo shartlari va moslik](#s4)
5. [Telegram bot va yopiq sinov](#s5)
6. [To‘lov va yetkazish xizmatlarini kengaytirish](#s6)
7. [Xaridorning beshta asosiy yo‘li](#s7)
8. [Holatlar va keyingi amal](#s8)
9. [Ombor, bron, muddatlar va kalendar](#s9)
10. [To‘lov, hisob va qaytarish](#s10)
11. [Yetkazish, manzil va kuryer](#s11)
12. [Kundalik boshqaruv va bildirishnomalar](#s12)
13. [Ma’lumotlar modeli va tranzaksiyalar](#s13)
14. [Ruxsatlar va ma’lumotlarni himoyalash](#s14)
15. [Mavjud kod bilan solishtirish](#s15)
16. [Joriy etish tartibi va V1 chegarasi](#s16)
17. [Qabul sinovlari](#s17)
18. [Pilot va natijalarni o‘lchash](#s18)
19. [Qarorlar asoslari va ochiq tekshiruvlar](#s19)

<a id="s1"></a>

## 1. Asosiy qarorlar

Sotuvchi uchta savollar guruhiga javob beradi, o‘ziga mos panelga kiradi va kerakli savdo yo‘lini ochadi. Xaridor Telegram Mini App va unga bog‘langan bot orqali ishlaydi. Sotuvchi veb-paneldan boshqaradi. Oddiy brauzerdagi ochiq havola xaridorning savdo ma’lumotlarini bermaydi.

| Masala | Yagona qoida |
|---|---|
| Do‘kon profili | Yo‘nalish boshlang‘ich tavsiyalarni beradi. Sotuvchining aniq javobi ustun. Profil almashtirish ma’lumotlarni o‘chirmaydi. |
| Xarid yo‘li | “O‘zi rasmiylashtiradi” va “Ikkala usul” savat orqali ishlaydi. Ikkinchisida chat faqat savollar uchun. Tijorat taklifi faqat “Avval kelishish” rejimida yuboriladi |
| Savdoni ochish | Panelga kirish, so‘rov olish va buyurtma qabul qilishning tayyorlik mezonlari alohida. Ommaga chiqarishni egasi tasdiqlaydi. |
| Narx va rozilik | Taklif versiyasi, qancha va qachon to‘lanishi, topshirish sharti va jami buyurtma yaratilganda saqlanadi. Yangilash uchun yangi rozilik kerak. |
| Hisob | So‘rov, buyurtma, yakunlangan sotuv va real tushum alohida hisoblanadi. Mijoz yuborgan to‘lov rasmi tekshiriladigan dalil. |
| Kengayish | To‘lov va yetkazish xizmatlari ikkita mustaqil ro‘yxatdan ulanadi. Yadro qoidalari xizmat nomiga bog‘lanmaydi. |
| Xatodan tiklanish | Bitta harakatning takrori bitta natija beradi. Pul, bron va tashqi chaqiruv natijasi noaniq bo‘lsa, avval asl operatsiya tekshiriladi. |

**Qoidalar ustuvorligi.** Amaldagi qonuniy talablar va xaridor bilan kelishilgan majburiyatlar, vakolatlar, pul va zaxira yaxlitligi har qanday shablondan ustun. Faol buyurtma o‘z versiyasida qoladi. Yangi harakatga tegishli xizmat ishlamasa, tizim uni to‘xtatib, vakolatli xodimga hal qilish vazifasini chiqaradi.

**Hujjatlar ustuvorligi.** Mahsulot qoidalarida ushbu hujjat ustun. docs/core.md texnik qoidalar uchun amal qiladi. Ular zid kelsa, ushbu hujjat bajariladi va core.md yangilanadi.

### Savdo obyektlari

| Obyekt | Ma’nosi | Pul yoki omborga ta’siri |
|---|---|---|
| Savat (cart) | Mijoz tanlagan variant va miqdorlar | Yo‘q |
| Savdo so‘rovi (inquiry) | Mijoz sotuvchidan kelishuv so‘radi | Yo‘q |
| Chat (conversation) | Shu do‘kon va mijoz o‘rtasidagi muloqot, buyurtmaga bog‘lanishi ixtiyoriy | Yo‘q |
| Narx taklifi (quote) | Sotuvchi tasdiqlashga yuborgan mahsulot, narx, to‘lov va olish shartlari | O‘zi hali savdo emas |
| Buyurtma (order) | Mijoz aniq shartlarga rozilik bildirgan mahsulot yoki xizmat | Qoidaga muvofiq bron. Daromad hali kafolatlanmagan |
| Ombor broni (reservation) | Mahsulot shu buyurtmaga ajratiladi | Sotuvga mavjud miqdor kamayadi, jismoniy qoldiq hali chiqmaydi |
| To‘lov / chek | Pul olish talabi, to‘lov dalili yoki tasdiqlangan tushum | Faqat tasdiqlangan hisob harakati pulni o‘zgartiradi |
| Topshirish (fulfillment) | Buyurtmani tayyorlashdan mijozga topshirishgacha | Tasdiqlangan topshirish/ombor operatsiyasi bilan bog‘liq |
| Yetkazish vazifasi | Biriktirilgan kuryer yoki tashqi yetkazuvchi | Faqat yetkazish usuli kerak bo‘lsa yaratiladi |
| Qaytarish | Qisman/to‘liq pul yoki mahsulotni qaytarish alohida jarayoni | Alohida tasdiqlangan harakatlar |

Chat bir nechta so‘rov va buyurtmani qamrab olishi mumkin. So‘rov buyurtmaga aylanganda avvalgi savat, kelishuv va chatga havola saqlanadi. Bir xil tugmani qayta bosish yangi buyurtma yoki qayta to‘lov yaratmasligi kerak.

**Atamalar.** “To‘lov dalili” xaridor yuborgan fayl, “tasdiqlangan tushum” moliyaviy qayd, “fiskal chek” esa xaridorga beriladigan hisob-kitob hujjati. “Tasdiqlash” tugmasida har doim obyekt nomi yoziladi. Mijoz taklifni qabul qiladi, kassir tushumni tekshiradi, operator buyurtmani ishga oladi.

<a id="s2"></a>

## 2. Sotuvchini ro‘yxatdan o‘tkazish

### Egalik va xodimlik

V1 da har bir egaga **bitta do‘kon** ochish huquqi beriladi. Birinchi qoralama ham shu limitga kiradi. Egasi panelga qaytsa, mavjud do‘kon yoki tugallanmagan qoralama ochiladi. Vaqtincha yopish, yangi tashkilot yaratish yoki boshqa qurilmadan kirish limitni oshirmaydi.

- Cheklov egasining akkauntiga nisbatan serverda tekshiriladi. Limit sozlamasi — `max_owned_stores = 1`. Bir paytda ikkita yaratish so‘rovi kelsa, egasi bo‘yicha tekshiruv va yaratish bitta tranzaksiyada bajariladi. Takroriy urinish mavjud qoralamaga olib boradi.
- Ma’lumotlar modeli bir egaga bir nechta do‘konni bog‘lay oladi. Bitta egaga faqat bitta satrni majburlaydigan doimiy cheklov qo‘yilmaydi. Keyin tarifdagi limit oshiriladi va ko‘p do‘konli tanlov hamda B09 sinovi yoqiladi.
- Boshqa do‘kondagi xodimlik egalik limitini sarflamaydi. Taklifni qabul qilgan xodimga tegishli ish joyi ochiladi. Ish joyini almashtirishda ruxsatlar va ko‘rinadigan ma’lumotlar qayta tekshiriladi.
- Dastlabki uch ekran egasi do‘kon yaratganda bir marta ko‘rsatiladi. Har bir ekran serverda qoralama sifatida saqlanadi.

### 1 / 3 · Do‘koningiz haqida

> Xaridorlar do‘koningizni qanday nom bilan taniydi?

- **Do‘kon nomi** — majburiy. Masalan, “Rayhon Cakes”. Nom saqlanadi, Telegram foydalanuvchi nomining bo‘shligi keyin tekshiriladi.
- **Asosan nima sotasiz?** — kiyim, qandolat, kosmetika, gullar, mebel yoki boshqa. Bitta asosiy yo‘nalish kifoya. “Boshqa” qo‘shimcha izoh talab qilmaydi.
- **Davom etish** — yopiq qoralamani saqlaydi. Tasdiqlangan hisob telefoni takror so‘ralmaydi. Kirish uchun telefon zarur bo‘lsa, u hisob ochish paytida olinadi. Ommaviy telefon keyin tanlanadi.
- Logotip o‘rnida vaqtincha nomning bosh harflari turadi. Logotip, ranglar, ijtimoiy tarmoqlar va banner panelda ixtiyoriy.

### 2 / 3 · Mahsulotni qanday tayyorlaysiz?

> Hozir qanday ishlasangiz, shuni tanlang. Keyin o‘zgartirish mumkin.

**Asosiy tanlov** — “Tayyor mahsulot sotaman”, “Buyurtma tushgach tayyorlayman” yoki “Ikkalasi ham”. Bitta javob shart. Oddiy mahsulot uchun boshqa katak belgilash shart emas.

**Yo‘nalishga mos tavsiya.** Masalan, kiyim uchun “Rang va o‘lcham bo‘yicha qoldiqni alohida yuritasizmi?” Sotuvchi **Variantlarni qo‘shish** yoki **Hozircha kerak emas** ni tanlay oladi. Qandolatchiga “Xaridordan kerakli sanani so‘raymizmi?” chiqadi. Tavsiya ixtiyoriy. “Boshqa imkoniyatlar” qolganlarini ochadi.

| Dastlabki yetti tanlov | Qayerga joylashtiriladi | Natija |
|---|---|---|
| Tayyor mahsulot | Asosiy tanlov | Mahsulot shaklida mavjudlik va zarur bo‘lsa qoldiq |
| Rang va o‘lcham | Mahsulot xususiyati | Rang, o‘lcham, hajm yoki boshqa variant bo‘yicha alohida narx va qoldiq |
| Buyurtma asosida | Asosiy tanlov | Izoh, tayyorlash muddati, kerak bo‘lsa namuna rasmi |
| Sana va vaqt | Ixtiyoriy talab | So‘ralgan sana, tasdiqlangan muddat va kalendar |
| Kelishiladigan narx | 3-ekran va mahsulot narxi | Narx taklifi. Bo‘sh narx hech qachon bepul degani emas |
| Komplekt | Mahsulot yaratishda | V1 da alohida tayyor to‘plam o‘z qoldig‘i bilan. Tarkibiy qismlardan avtomatik yechish keyin |
| Takroriy buyurtma | Buyurtmalar tarixi | Avvalgi tarkibni yangi savatga ko‘chirish, narx va mavjudlikni qayta tekshirish. Avtomatik obuna alohida imkoniyat |

[GOV.UK tanlov qo‘llanmasi](https://design-system.service.gov.uk/components/checkboxes/) asosida tavsiyalarni oldindan belgilangan javoblardan ajratamiz. Bir marta tanlangan javob ortga qaytilganda saqlanadi. Yo‘nalish almashsa qo‘lda tanlangan imkoniyatlar saqlanadi.

### 3 / 3 · Xaridor qanday buyurtma beradi?

| Sotuvchi tanlovi | Xaridorning asosiy tugmasi | Panelda birinchi navbatda |
|---|---|---|
| **O‘zi rasmiylashtiradi** · Narx va mavjudlik aniq | Buyurtma berish | Buyurtmalar, qoldiq va to‘lov nazorati |
| **Avval kelishish** · Narx, muddat yoki mavjudlikni aniqlayman | So‘rov yuborish, keyin taklifni ko‘rib chiqish | So‘rovlar, yozishmalar, takliflar |
| **Ikkala usul** · Xaridor o‘zi buyurtma beradi yoki savol yozadi | Buyurtma berish va Savol berish | Buyurtmalar va javob kutayotgan savollar |

**V1 chegarasi.** “Ikkala usul”da savol chatni ochadi. Sotuvchi javob beradi, xaridor o‘sha savatga qaytadi. Chatdan narx taklifini yaratish, yuborish yoki qabul qilishga ruxsat berilmaydi. Interfeys va server bir xil qoidani bajaradi. Turli savdo yo‘llari bitta savatda aralashtirilmaydi.

Narxi kelishiladigan mahsulot mustaqil savdo rejimida qoralama bo‘lib turadi. Sotuvchi **Narx va sotish shartlarini belgilang** yoki **Do‘konni avval kelishish rejimiga o‘tkazing** ni tanlaydi. Ikkinchi tanlov butun do‘konga ta’sirini ko‘rsatadi. O‘zgarish faqat ega tasdig‘idan keyin kuchga kiradi.

**Ekranning pastida natija yangilanadi.** “Rayhon Cakes · Xaridor sana va istagini yozadi. Siz narx va muddatni yuborasiz. Panelda So‘rovlar, Kalendar va Tayyorlash bo‘limlari ko‘rinadi.” Yakuniy tugma — **Panelga o‘tish**.

Har ekran javoblarni saqlaydi. Orqaga qaytish, qayta yuklash yoki ikki marta bosish ikkinchi do‘kon yaratmaydi. Saqlashda xato chiqsa, kiritilgan qiymatlar qoladi va qayta urinish taklif qilinadi.

### Saqlanadigan natija

| Tanlov | Asosiy yo‘l | Maslahat | Xaridor amali |
|---|---|---|---|
| O‘zi rasmiylashtiradi | `direct` | O‘chiq | Savatni tasdiqlash |
| Avval kelishish | `quote` | Yoqilgan | So‘rov yuborish, so‘ng aniq taklifni qabul qilish |
| Ikkala usul | `direct` | Yoqilgan | Mustaqil xarid yoki savol berish. Javobdan so‘ng shu savatga qaytish |

Individual ish, variant, tayyor mahsulot va sana mahsulot xususiyatlari sifatida saqlanadi. Buyurtmaga tayyorlanadigan mahsulotning narxi, muddati va mavjud quvvati ishonchli aniqlansa mustaqil xarid mumkin. Sotuvchining alohida tasdig‘i talab etilsa taklif yo‘li ishlatiladi.

**Rejimni almashtirish.** Sotuvchi “Avval kelishish”dan chiqmoqchi bo‘lsa, hali qabul qilinmagan faol takliflar ro‘yxati ko‘rsatiladi. Ularni tegishli qoidaga ko‘ra yopish yoki muddati tugashini kutish kerak. Qabul qilingan taklifdan yaratilgan buyurtmalar o‘z shartlari bilan davom etadi.

<a id="s3"></a>

## 3. Moslashtirilgan panel va savdoni ochish

Asosiy bo‘limlar — Bosh sahifa, Mahsulotlar yoki Xizmat namunalari, Buyurtmalar, Mijozlar va Sozlamalar. Moliyaviy yozuvlar vakolatli foydalanuvchi uchun doimo mavjud. Birinchi ekrandagi tartib va tezkor amallar sotuvchining javobiga moslashadi.

| Yo‘nalish | Taklif qilinadigan sozlama | Birinchi amal | Amalda ko‘rinadigan farq |
|---|---|---|---|
| Kiyim | Tayyor, variantli | Birinchi modelni qo‘shish | Rang × o‘lcham kataklari, qoldiq, vaqtli bronlar. Tikuvchida o‘lchov va muddat ustun |
| Qandolat | Buyurtmaga, sana bilan | Tort uchun so‘rov tuzish | Sana, porsiya yoki vazn, yozuv, namuna rasmi, tayyorlash. Tayyor shirinlik uchun oddiy narx va qoldiq yetadi |
| Kosmetika | Tayyor, hajm yoki tus | Birinchi mahsulotni qo‘shish | Hajm/tus bo‘yicha qoldiq, kam qolganlar va buyurtmalar |
| Gullar | Tayyor va buyurtmaga, sana bilan | Guldasta qo‘shish | Yetkazish oralig‘i, qabul qiluvchi xaridordan boshqa bo‘lishi mumkin. Olib ketishda bu maydonlar yashiriladi |
| Mebel | Buyurtmaga, kelishilgan narx | Narx so‘rovi tuzish | O‘lcham, material, rasm, taklif, ishlab chiqarish muddati. Tayyor stul oddiy mahsulot bo‘la oladi |
| Boshqa | Sotuvchining o‘z javoblari | Mahsulot yoki so‘rov qo‘shish | Keraksiz maxsus maydonlar yo‘q |

**Tanlov ustuvorligi** — mahsulot uchun aniq kiritilgan ma’lumot, do‘kon egasi tanlagan qoida, so‘ng yo‘nalish tavsiyasi. Moliyaviy va mavjudlik tekshiruvlari har uchalasiga tatbiq etiladi. Biror modul dasturda tayyor bo‘lmasa, sotuvchiga faol imkoniyat sifatida ko‘rsatilmaydi.

### Savdoni boshlash ro‘yxati

[GOV.UK vazifalar ro‘yxati](https://design-system.service.gov.uk/patterns/complete-multiple-tasks/) tamoyiliga ko‘ra bir-biriga bog‘liq bo‘lmagan ishlarni istalgan tartibda tugatish mumkin. Har bandga “Boshlanmagan”, “Davom etmoqda”, “Tekshiruvda”, “Tayyor” yoki aniq xato yoziladi. Bitta asosiy tugma eng foydali keyingi amalni ochadi.

**Masalan, qandolatchi uchun dastlabki ko‘rinish**

> **Rayhon Cakes**  
> Do‘kon hozircha faqat sizga ko‘rinadi.  
> **Tort uchun so‘rov tuzing**  
> Xaridordan sana, necha kishilik tort kerakligi va bezak haqidagi istagini so‘raymiz.  
> Keyingi ishlar · Telegram botini ulash → Sinov so‘rovini olish → So‘rovlarni ochish.

| Tayyorlik sharti | Faqat so‘rov olish | Taklif orqali haqiqiy buyurtma | Mustaqil buyurtma |
|---|---|---|---|
| Mijoz nimani tanlaydi? | Kamida bir haqiqiy mahsulot yoki so‘rov shakli | So‘rovdagi aniq tarkib va miqdor | Kamida bir faol mahsulot, narx va tasdiqlanadigan mavjudlik |
| Bot va javobgar | Bot ishlaydi, mas’ul egaga yoki xodimga sinov so‘rovi yetadi | Shu bog‘lanish va mijozga taklif qaytishi tekshiriladi | Bot, Mini App va buyurtmani qabul qiluvchi mas’ul tekshiriladi |
| Sotuvchi va shartlar | Ommaviy ko‘rinish, aloqa, ma’lumotlardan foydalanish va faoliyatga tatbiq etiladigan talablar tekshiriladi | Oferta rekvizitlari va amaldagi shartlar taklif yuborishdan oldin | Oferta rekvizitlari va amaldagi shartlar buyurtma tugmasi ochilishidan oldin |
| To‘lov va topshirish | Tanlanmagan bo‘lishi mumkin | Har bir taklifda aniq summa, muddat va ishlaydigan usul | Har bir faol xarid yo‘li bo‘yicha kamida bitta mos kombinatsiya |
| Sinov | So‘rov yuborish va javobni olish | Taklif yuborish, qabul qilish va to‘lov holatini ko‘rish | Savat, to‘lov ssenariysi va buyurtmaning panelga tushishi |
| Yakuniy amal | So‘rovlarni ochish | Taklif orqali buyurtma olishni yoqish | Buyurtmalarni ochish |

Sinovlar mahsulot taklifidagi sifat mezoni. Test rejimida haqiqiy pul yechilmaydi, ombor o‘zgarmaydi, kuryer chaqirilmaydi va statistika ifloslanmaydi. Simulyatsiya alohida belgilanadi. Bu provayderning haqiqiy ulanish sinovi o‘rnini bosmaydi.

Alohida “Keyinroq” bo‘limida logotip, muqova, boshqa to‘lov usuli, qo‘shimcha kuryer va xodimlar turadi. Ular majburiy ishlar hisobiga kirmaydi. Savdo ochilgach panelda ulashish havolasi va kundalik ishlar navbati chiqadi.

### Do‘kon holatlari

| Holat | Yangi xaridorga ochiq | Ruxsat etilmagan amal |
|---|---|---|
| `draft` · Qoralama | Faqat egasi va ruxsatli sinovchi ko‘radi | Ommaviy so‘rov, buyurtma yoki haqiqiy to‘lov |
| `inquiries_only` · So‘rovlar ochiq | Katalog, maslahat va majburiyat tug‘dirmaydigan murojaat | Qabul qilinadigan tijorat taklifi, bron, buyurtma va to‘lov talabi |
| `live` · Buyurtmalar ochiq | Tanlangan asosiy yo‘l va ishlaydigan qo‘shimcha imkoniyatlar | Tayyor bo‘lmagan usul, narxi noaniq yoki kerakli zaxirasi yo‘q xarid |
| `paused` · Vaqtincha yopiq | Yopilganlik xabari, ruxsatli mijozga avvalgi buyurtmalar va yordam | Yangi so‘rov yoki savdo. Avvalgi majburiyatlar bajariladi |

Qoralamadan sinov va egasi tasdig‘i bilan bevosita `live` holatiga o‘tish mumkin. So‘rovlarni alohida ochish ixtiyoriy. Do‘konning tanlangan holati va ayni paytda ishlayotgan xizmatlar alohida saqlanadi. Xizmat uzilishi boshqa tayyor yo‘llarni o‘chirmaydi. Barcha zarur yo‘llar uzilsa yangi savdo bloklanadi, sabab va tiklash amali ko‘rinadi. Egasi yopgan do‘kon avtomatik ochilmaydi.

**Vaqtincha yopish.** Yangi savatni tasdiqlash, yangi murojaat, taklif yuborish va hali qabul qilinmagan taklifdan buyurtma yaratish bloklanadi. Mavjud buyurtmaning to‘lovi, dalil tekshiruvi, tayyorlash, topshirish va qaytarish davom etadi. Ochiq muddatlar avtomatik uzaymaydi. Qayta ochishda egasi tayyorlikni tekshiradi.

### Modulni yashirish va o‘chirish

| Amal | Yangi ishlar | Oldingi ishlar |
|---|---|---|
| Menyudan yashirish | Jarayon davom etadi | Qidiruv, tegishli buyurtma va vazifalar orqali topiladi |
| Yangi ishlar uchun o‘chirish | Yangi so‘rov yoki amal yaratilmaydi | Ochiq ishlar “Yakunlash kerak” ro‘yxatida qoladi |
| Qayta yoqish | Yangi ishlar amaldagi qoidalar bo‘yicha davom etadi | Tarix, qoldiq va bog‘lanishlar qaytadan yaratilmaydi |

Masalan, “Kalendarni o‘chirsangiz, 4 ta tasdiqlangan tort buyurtmasining muddati saqlanadi. Yangi so‘rovlarda sana so‘ralmaydi.” Agar mahsulot sanasiz ishlay olmasa, avval unga boshqa qoida belgilash yoki nashrdan olish taklif etiladi.

<a id="s4"></a>

## 4. Savdo shartlari va moslik

### Sotuvchi javob beradigan savollar

1. **Xaridor mahsulotni qanday oladi?** Olib ketish uchun manzil va ish vaqti kerak. O‘z kuryeri uchun hudud, narx va kim topshirishi kerak. Tashqi kuryer uchun narxni kim to‘lashi va qanday hisoblash aniqlanadi. “Chatda kelishamiz” faqat so‘rovga mos.
2. **Qachon pul olasiz?** To‘liq oldindan, avans, olganda yoki “Avval kelishish” rejimida taklif tuzishda aniqlayman. Avansda foiz yoki summa, hisoblash asosi, qoldiq muddati va bekor qilish sharti ko‘rsatiladi.
3. **Qanday qabul qilasiz?** Mos biznes hisobiga o‘tkazma, ulangan CLICK, shartlari bajarilgan naqd to‘lov. Har bir vosita uchun to‘lovni kim tasdiqlashi va xaridorga tegishli hujjat qanday berilishi belgilanadi.
4. **Xaridor nima ko‘radi?** Misol summada mahsulot, yetkazish, hozir to‘lanadigan pul va keyingi qoldiq alohida ko‘rsatiladi. Xato chiqsa, tegishli joyda uni tuzatish tugmasi turadi.

| Muammo | Tizim javobi |
|---|---|
| 30% avans, faqat olganda naqd | “Avansni olish uchun oldindan to‘lov usulini qo‘shing yoki to‘lov shartini o‘zgartiring.” |
| CLICK tekshiruvda, olib ketishda naqd ishlaydi | Naqd yo‘li ochilishi mumkin. CLICK tayyor bo‘lguncha yashirin |
| Kuryer pul yig‘maydi | O‘sha yetkazish yo‘li uchun olganda naqd tanlovi chiqarilmaydi |
| Yandex tarifi noma’lum | Xaridorga oldindan belgilangan sotuvchi tarifi yoki kelishuv. Bepul deb chiqarilmaydi |
| Kerakli sana band | Boshqa sana so‘raladi. Kalendar sig‘imi tekshirilmasa, sana “So‘ralgan” deb ko‘rinadi |
| Oxirgi ishlaydigan usul o‘chirilmoqda | Ta’sir ko‘rsatiladi. Egasi muqobil usulni tayyorlaydi yoki yangi buyurtmalarni ongli ravishda to‘xtatadi |

**Avans namunasi.** Tort 300 000 so‘m, yetkazish 20 000 so‘m. Jami summadan 30% avans 96 000 so‘m, qoldiq 224 000 so‘m. Faqat tortdan 30% avans 90 000 so‘m, qoldiq 230 000 so‘m. Qaysi qoida tanlangani taklifda ko‘rinadi. Ushbu foiz misol uchun olingan.

**Siyosat va vosita.** To‘lov siyosati pul qachon va qancha olinishini belgilaydi. Vosita — naqd, o‘tkazma yoki onlayn to‘lov. Provayder shu vositani bajaradigan xizmat. Topshirish usuli — olib ketish yoki yetkazish. Uni sotuvchi, o‘z kuryeri yoki tashqi xizmat bajarishi mumkin.

- Avans 1–99% yoki noldan katta va jamidan kichik butun so‘mdagi qat’iy summa. Foiz bazasi chegirmadan keyingi mahsulotlar summasi yoki jami. To‘liq oldindan va olganda to‘lov alohida siyosatlar. Qoldiqni qabul qiluvchi va vaqt oldindan belgilanadi.
- Olib ketish manzili, ish vaqti va kerak bo‘lsa vaqt oralig‘i ko‘rsatiladi. Olib ketishda xaridorning yetkazish manzili va GPS so‘ralmaydi.
- Yetkazishda qat’iy narx, hudud tarifi, belgilangan summadan bepul yoki xizmatdan olingan amal qiluvchi narx ishlatiladi. Kelishiladigan tarif faqat so‘rovga mos. Noma’lum haq nolga aylantirilmaydi.
- Mos variant qolmasa, buyurtma tasdiqlanmaydi. Bitta variant bo‘lsa tizim tanlab, shartini ochiq ko‘rsatadi. Ikki yoki undan ko‘p bo‘lsa xaridor tanlaydi. O‘chirilgan usul interfeysdan olinadi va server ham uni rad etadi.
- Qoralamada to‘liq bo‘lmagan sozlamalarni saqlash mumkin. Faollashtirishda har bir e’lon qilingan yo‘l tekshiriladi. Noto‘g‘ri tahrir amaldagi versiyani buzmaydi.

### Moslikni hisoblash

Avval sotuvchi yoqqan xizmatlardan do‘kon, filial, muhit, valyuta, summa, hudud, vaqt va mahsulotga moslari olinadi. So‘ng oldindan to‘lov, qoldiq va kuryer vakolati tekshiriladi. Har bir to‘lov bosqichi uchun kamida bitta bajariladigan kombinatsiya qolishi kerak. Xaridor manzili, miqdori yoki vaqtni o‘zgartirsa narx va usullar qayta hisoblanadi. Yakuniy tasdiqdan oldin server ayni hisobni takrorlaydi.

### O‘zbekiston bo‘yicha tekshiruvlar

- [O‘RQ-792, 9, 13, 16 va 21-moddalar](https://lex.uz/uz/docs/-6213382). Brend nomidan tashqari oferta beruvchining nomi, pochta va elektron manzili, telefoni, tegishli ruxsatlar, shartnoma tuzish, qabul qilish va uni chaqirib olish, shartlarni o‘zgartirish, narx, yetkazish, to‘lov va qaytarish tartibi qamrab olinadi. Havola orqali qo‘shilgan shartlar aniq ko‘rsatiladi. Shartlarning o‘zbekcha matni bo‘ladi. 2026-yil 12-dekabrdan kuchga kirgan tahrirda qaytarish shartlari 16-moddada aniq ko‘rsatilgan.
- [22–23-moddalar](https://lex.uz/uz/docs/-6213382). Sotuvchining maqomiga mos alohida hisobvaraq yoki ruxsat etilgan elektron hamyon tekshiriladi. Elektron to‘lov uchun virtual kassa elektron chekini yetkazish, naqd uchun tegishli tasdiqlovchi hujjat berish jarayoni aniqlanadi. Mijoz yuborgan skrinshot pul tushganini mustaqil tasdiqlamaydi va fiskal chek vazifasini bajarmaydi.
- [CLICK Business](https://business.click.uz/uz) uchun shartnoma, tegishli do‘konning rekvizitlari va integratsiya sinovi kerak. [Yandex Delivery O‘zbekiston](https://delivery.yandex.uz/) dinamik narx qo‘llanishini tushuntiradi. Birinchi savdo yo‘li tayyor bo‘lgach, Yandex orqali yetkazish yoqilsa, buyurtmani sotuvchi tashqi xizmatda tasdiqlaydi. Ilovani ochish bilan kuryer tayinlangan deb hisoblanmaydi.
- Ishga tushirishdan oldin Tijoratchining amaldagi huquqiy roli, sotuvchilar toifalari va fiskal jarayonlarini mahalliy mutaxassis bilan tekshirish zarur. Agar elektron savdo platformasi operatori talablari tatbiq etilsa, tegishli ruxsatlarni tekshirish va boshqa operator majburiyatlari ham hisobga olinadi. “So‘rov” deb nomlashning o‘zi huquqiy istisno bermaydi. Bu rejimda majburiyat tug‘diradigan taklif va to‘lov funksiyalari yopiq turadi.

<a id="s5"></a>

## 5. Telegram bot va yopiq sinov

### Birinchi savdo uchun mavjud bot

Asosiy tugma — **Mavjud botni ulash**. **Keyinroq** tugmasi qoralamaga qaytaradi. Boti yo‘q sotuvchi avval BotFather’da bot yaratadi. Dastlabki to‘liq savdo sinoviga boshqaruvchi bot kerak bo‘lmaydi.

Bot nomi va username ko‘rsatiladi. [getMe](https://core.telegram.org/bots/api#getme) bilan botni, [getWebhookInfo](https://core.telegram.org/bots/api#getwebhookinfo) bilan ulangan manzilni tekshiramiz. Ikkinchi do‘konga biriktirilgan botni qayta bog‘lamaymiz. Webhook bo‘shligi boshqa xizmat ishlamayotganiga kafolat bermaydi. Avvalgi xizmatni almashtirish xavfi tushuntiriladi, ruxsatsiz webhook va profil o‘zgartirilmaydi. Token zarur bo‘lsa faqat himoyalangan admin shaklidan olinadi, chatga jo‘natilmaydi, tahlilga yoki loglarga yozilmaydi.

Menyu orqali yopiq Mini App sinovini o‘tkazamiz. Bot egasi ulanishni tasdiqlamaguncha xaridorlarga savdo ochilmaydi.

### Keyingi bosqichda avtomatik bot yaratish

1. Birinchi to‘liq savdo yo‘li sinovdan o‘tgach, boshqaruvchi bot sozlangach, do‘konlar uchun **Yangi bot yaratish** tugmasi qo‘shiladi. Egasi bir martalik havola yoki QR-kod orqali Telegram’ga o‘tadi. Yaratishdan oldin ayni egaga va do‘konga ruxsat tekshiriladi.
2. Telegram’ning [Managed Bots](https://core.telegram.org/bots/features#managed-bots) imkoniyati yoqilgan bo‘lishi kerak. Shaxsiy chatdagi [KeyboardButtonRequestManagedBot](https://core.telegram.org/bots/api#keyboardbuttonrequestmanagedbot) orqali so‘rov raqami, taklif qilingan nom va username beriladi. Masalan, “Rayhon Cakes” va “RayhonCakesBot”. Band nomni sotuvchi Telegram’da o‘zgartira oladi.
3. Sotuvchi Telegram’da yaratishni tasdiqlaydi. Tizim qaytgan so‘rov raqami, egasi, bot IDsi va do‘kon bog‘lanishini tekshiradi. Faqat o‘xshash nomga qarab biriktirmaydi. [getManagedBotToken](https://core.telegram.org/bots/api#getmanagedbottoken) serverda ishlaydi. Sotuvchi tokenni ko‘chirib yurmaydi.
4. **Botda shunday ko‘rinadi** oynasida nom, qisqa tavsif, to‘liq tavsif, mavjud bo‘lsa rasm va “Do‘konni ochish” tugmasi tekshiriladi. [Bot API](https://core.telegram.org/bots/api#setmyname) nom uchun 64, qisqa tavsif uchun 120, tavsif uchun 512 belgigacha ruxsat beradi. Tavsifga tasdiqlanmagan yetkazish yoki narx va’dasi qo‘shilmaydi.
5. [Menyu tugmasi](https://core.telegram.org/bots/webapps#launching-mini-apps-from-the-menu-button) bilan do‘kon ochiladi. Bot profilidagi alohida **Main Mini App** tugmasi uchun BotFather sozlamasi alohida tekshiriladi. Menyu ishlashi profil tugmasi ham tayyorligini anglatmaydi.

### Sinov

- Egasi Telegram’da **Xaridor sifatida sinash** ni bosadi. Faqat ruxsatli sinovchi yopiq do‘konni ko‘radi. Oddiy brauzerda xaridor ma’lumotlari ochilmaydi. Server [Telegram initData](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app) ni tekshiradi.
- So‘rov yo‘lida mahsulot va izoh mas’ulga yetadi, javob esa sinovchiga qaytadi. Xabar ruxsati rad etilsa, so‘rov saqlanadi va Mini App ichida ko‘rinadi. Qayta bog‘lash taklif qilinadi.
- Savat yo‘lida tanlangan variant, jami, to‘lov va topshirish holati tekshiriladi. Sinovdan keyin aniq natija chiqadi. Masalan, “So‘rov panelga keldi. Javob Telegram’ga yetmadi. Botga xabar yuborishga ruxsat bering”.
- Faqat tayyor yo‘llar bo‘yicha egasi ochishni tasdiqlaydi. Bot yoki to‘lov sozlamasi keyin buzilsa, ta’sirlangan yangi amallar to‘xtaydi, egaga xabar va qayta sinash tugmasi chiqadi. Mavjud buyurtmalar panelda qoladi.

**Bog‘lanish uzilganda.** Do‘konning ichki identifikatori barqaror qoladi. Botga ruxsat bekor qilinsa, yangi Telegram amallari to‘xtaydi. Yangi token serverdagi himoyalangan saqlash joyida yangilanadi. Egasi bog‘lanishni qayta sinaydi. Eski botga kelgan kechikkan xabar boshqa do‘konga yozilmaydi.

<a id="s6"></a>

## 6. To‘lov va yetkazish xizmatlarini kengaytirish

**Birinchi kundan kerak bo‘ladigan qism.** To‘lov va topshirish uchun alohida interfeyslar, xizmat kodi, do‘kon ulanishi, variant IDsi va takroriy amalni nazorat qilish qoidasi. Dastlab naqd to‘lov va olib ketish shu interfeyslar orqali ishlaydi. Katalogni boshqarish oynalari, tashqi hisoblar va boshqa provayderlar birinchi to‘liq yo‘l sinovidan keyin qo‘shiladi.

**Asosiy talab.** Bir do‘konda bir paytning o‘zida bir nechta to‘lov va yetkazish xizmati ishlashi mumkin. Bitta xizmatning yangi integratsiyasi alohida adapter, sozlama va testlar bilan qo‘shiladi. Oldindan qo‘llangan imkoniyatlar doirasida yangi xizmat qo‘shish uchun buyurtma holatlari, savat yoki har bir ekran qayta yozilmaydi. Yangi biznes imkoniyati kerak bo‘lsa, u avval umumiy shartnoma va sinovlarga qo‘shiladi.

### Uch darajali sozlash

| Daraja | Kim boshqaradi | Saqlanadigan ma’lumot |
|---|---|---|
| Xizmatlar katalogi | Platforma administratori | O‘zgarmas kod, turi, nom va belgi, adapter versiyasi, qo‘llaydigan imkoniyatlar, kerakli maydonlar va sinov muhiti |
| Do‘kon ulanishi | Egasi yoki alohida vakolatli xodim | Do‘kon, filiallar, savdo hisobi yoki jo‘natish shartnomasi, maxfiy kalitga havola, muhit, ruxsatlar, tekshiruv va ulanish holati |
| Xaridorga taklif | Do‘kon | Ko‘rinadigan nom, tartib, hudud, summa chegaralari, valyuta, ish vaqti, tarif, kim to‘lashi va mos to‘lov yoki topshirish usullari |

Platforma yangi xizmatni ro‘yxatga qo‘shganda u do‘konlarda avtomatik yoqilmaydi. Egasi **Sozlamalar → To‘lovlar** yoki **Yetkazish → Xizmat qo‘shish** orqali tanlaydi. Bir xizmat uchun filial yoki savdo hisobi bo‘yicha alohida ulanishlar mumkin. Ustuvorlik faqat tartibni belgilaydi. To‘lov yoki jo‘natmani boshqa kompaniyaga o‘tkazish alohida qaror.

**Ulanish holati** — `draft` → `testing` → `active` → `draining` → `disabled`. `draining` yangi amallarni taqiqlab, mavjud tranzaksiyalarni tekshirish, qaytarish va jo‘natmalarni tugatishga imkon beradi. Aloqa sifati alohida `healthy / degraded / unavailable` ko‘rsatkichi bilan yuritiladi. Ruxsat bekor qilingan yoki kalit xavf ostida bo‘lgan holatda ulanish darhol to‘xtaydi va ochiq ishlar qo‘lda tekshirishga beriladi.

### Adapterlar uchun minimal shartnoma

| Turi | Umumiy funksiyalar | Qo‘llansa yoqiladigan imkoniyatlar |
|---|---|---|
| To‘lov | Shartlarni tekshirish, to‘lov urinishini ochish, natijani aniqlash, tashqi yoki qo‘lda tasdiqlangan holatni yagona ko‘rinishga keltirish | To‘lov havolasi, QR, avans, bekor qilish, to‘liq yoki qisman qaytarish, xabarnoma, hisoblarni solishtirish |
| Yetkazish | Xizmat hududi va shartlarini tekshirish, narx yoki kelishuv talabini qaytarish, topshirish vazifasini yaratish, natijani qayd qilish | Jonli tarif va amal muddati, vaqt oralig‘i, og‘irlik va o‘lcham, tashqi chaqiruv, kuzatish, olganda pul yig‘ish, bekor qilish, qaytarma jo‘natma |

- Har bir adapter o‘z imkoniyatlarini e’lon qiladi. Tizim shartnoma, do‘kon sozlamasi va joriy xizmat holati ruxsat bergan amallarnigina chiqaradi. Avtomatik qaytarish mavjud bo‘lmasa, mas’ul xodimga nazorat qilinadigan qo‘lda qaytarish vazifasi ochiladi.
- Ichki naqd, bank o‘tkazmasi, olib ketish va o‘z kuryeri tashqi API talab qilmaydigan usullar. Tashqi oynani ochuvchi xizmat va to‘liq API integratsiyasi alohida turlar. Tizim ularning tasdiqlash imkoniyatini tenglashtirmaydi.
- `payment_method` to‘lov turini bildiradi. `provider_code` xizmatni, `connection_id` aynan qaysi do‘kon hisobini, `external_id` tashqi operatsiyani bildiradi. Yetkazishda ham usul, xizmat va jo‘natma raqami alohida. Nom yoki logotip o‘zgarishi tarixni o‘zgartirmaydi.
- Narx javobida valyuta, xaridor to‘laydigan haq, sotuvchining xarajati, kim to‘lashi, amal qilish muddati va tarif identifikatori ajratiladi. Provayder komissiyasi xaridor narxiga yashirincha qo‘shilmaydi. Mijoz summani tasdiqlaganidan keyin xizmat tannarxi oshsa, farqni sotuvchi qoplaydi yoki yangi shartlarga rozilik oladi.
- Tashqi buyurtma uchun faqat tegishli xizmatga kerak bo‘lgan ma’lumot uzatiladi. Kalit va tokenlar buyurtma nusxasiga, mijozga, logga yoki hisobotga tushmaydi. Sinov va haqiqiy hisoblar ajratiladi.

### Xato va takroriy chaqiruvlar

| Vaziyat | Majburiy natija |
|---|---|
| Bir xizmat ishlamayapti, hali urinish yo‘q | Mos muqobillarni ko‘rsatish. Mijoz usul va yangilangan narxni tasdiqlaydi |
| To‘lov yoki kuryer chaqiruvi yuborildi, javob kelmadi | `unknown` holatini saqlash. O‘sha ulanish va operatsiya bo‘yicha tekshirish. Natija aniqlanmasdan pulni qayta yechmaslik va ikkinchi kuryerni chaqirmaslik |
| Xabar qayta yoki eski tartibda keldi | Xizmatning tasdiqlash usuli bilan tekshirish, hodisani bir marta hisoblash. Eski xabar yakunlangan holatni orqaga qaytarmaydi |
| Xizmatga ulanish almashtirildi | Avvalgi hisobga tegishli qaytarish, xabar va solishtirish avvalgi operatsiyaga bog‘lanadi. Yangi hisob faqat yangi tanlovlarga ishlaydi |
| Buyurtma oldindan to‘langan, kuryer bekor qildi | To‘lov saqlanadi. Avvalgi jo‘natmaning bekor bo‘lgani tekshirilgach qayta yetkazish yoki qaytarish kelishiladi |
| Kuryer pul yig‘di | Mijozning to‘lovi bir marta qayd qilinadi. Kuryerning keyingi hisob-kitobi alohida ichki harakat |
| Tashqi xizmat yangi, noma’lum status berdi | Xom kod va xavfsiz texnik ma’lumot saqlanadi, xodimga tekshiruv ochiladi. Avtomatik “to‘landi” yoki “topshirildi” berilmaydi |

**Bir martalik bajarish.** Mahalliy amal va yuborilishi kerak bo‘lgan voqea bitta tranzaksiyada yoziladi. Tashqi xizmatga chaqiruv bazani uzoq vaqt qulflamaydi. Chiquvchi amal kaliti takror urinishlarda o‘zgarmaydi. Kiruvchi hodisa uchun kamida muhit, ulanish va tashqi hodisa IDsi bilan takrorlar ajratiladi. Moliyaviy kirim yoki jo‘natmaning o‘zi ham tashqi operatsiya bo‘yicha alohida tekshiriladi. Provayder takroriy chaqiruvni himoyalamasa, noaniq natija avtomatik qayta yuborilmaydi.

**Kengayish misoli.** Birinchi do‘kon olib ketishda naqd va kuryerda o‘tkazma qabul qiladi. Keyin ikkinchi onlayn to‘lov xizmati va faqat Toshkentda ishlaydigan kuryerni qo‘shadi. Ikkinchi do‘kon o‘zgarmaydi. Toshkentdan tashqarida yangi kuryer ko‘rinmaydi. Avvalgi xizmatdagi pulni qaytarish eski operatsiyaga bog‘lanadi. Bu namuna hech bir bo‘lajak provayder bilan shartnoma mavjudligini anglatmaydi.

<a id="s7"></a>

## 7. Xaridorning beshta asosiy yo‘li

Avval **E yo‘li** bo‘yicha olib ketish va **C yo‘lidagi** olganda naqd to‘lov birgalikda sinaladi. A–E harflari ssenariyni bildiradi. Qurish tartibi [16-bo‘limda](#s16) berilgan.

### A. Tayyor mahsulot, oldindan o‘tkazma va yetkazish

**Misol.** Instagram kiyim do‘koni. Olib ketish yo‘q. Sotuvchi to‘liq oldindan to‘lov oladi va Yandex yoki o‘z kuryeridan foydalanadi.

#### Xaridor oqimi

1. Telegram Mini Appda mahsulot, rang, o‘lcham, miqdor tanlanadi.
2. Savatdagi narx va mavjudlik serverdan qayta tekshiriladi.
3. Buyurtma oynasida faqat ism/telefon va yetkazish manzili chiqadi. Saqlangan ma’lumot faqat shu do‘konda, rozilik bilan ishlatiladi. GPS yoki xaritada nuqta ixtiyoriy.
4. Yetkazish usuli va aniq summa ko‘rsatiladi. O‘tkazma yagona usul bo‘lsa ortiqcha tanlov bo‘lmaydi.
5. “Buyurtmani tasdiqlash” bosilganda server bitta buyurtma, narx nusxasi va vaqtli bron yaratadi.
6. Do‘konning tekshirilgan hisob rekviziti, to‘lanadigan summa va chek yuborish oynasi ko‘rsatiladi. To‘lovga kelmasdan chek so‘ralmaydi.
7. Mijoz chekni jo‘natadi. **To‘lov tekshirilmoqda** holati chiqadi. Takror yuborish ikkinchi kirim yaratmaydi.
8. Kassir tushumni tekshiradi. Tasdiqlasa, bitta to‘lov qaydi yaratiladi. Dalil rad etilsa, sababi oddiy tilda ko‘rsatiladi. Tushum yo‘qligi aniqlansa, dalilni qayta yuborish uchun rad etilgan paytdan boshlab bir marta 1 soat beriladi va bron saqlanadi. Asl muddatdan 1 soatdan ko‘proq vaqt qolgan bo‘lsa, o‘sha muddat amal qiladi. Keyingi imkoniyat faqat sotuvchining qayd etilgan qarori bilan beriladi.
9. Kerakli avans/to‘liq summa tasdiqlangach buyurtmani tasdiqlash mumkin. V1 da sotuvchi buyurtmani alohida tasdiqlaydi.
10. Buyurtma tayyorlanadi, tayyor bo‘lganda yetkazishga beriladi.
11. Kuryer yoki admin topshirishni tasdiqlaydi. Qolgan pul 0 va boshqa yakunlash shartlari bajarilgan bo‘lsa buyurtma yakunlanadi.

#### Admin amallari

| Bosqich | Asosiy tugma | Qo‘shimcha |
|---|---|---|
| Chek keldi | Chekni tekshirish | Rasm, to‘lov summasi, rad etish sababi, mijozga yozish |
| Talab qilingan to‘lov qoplandi | Buyurtmani tasdiqlash | Bron, tushum va qoldiqni ko‘rish |
| Tasdiqlangan | Tayyorlashni boshlash | Tezkor tayyor mahsulotda “Tayyor” |
| Tayyor | Yetkazishni boshlash | O‘z kuryeri / Yandexga o‘tish |
| Mijozga topshirildi | Yakunlash | To‘lov qoldig‘i va audit |

### B. “Avval kelishish” rejimida savatdan taklifga o‘tish

**Misol.** kichik kiyim yoki sovg‘a do‘konida mahsulot bo‘yicha qo‘shimcha savol, o‘lcham, rang, yetkazish narxi kelishiladi. Ayrim mahsulotlar katalogda bo‘lsa ham real zaxira sotuvchi tasdiqlaydi.

1. Xaridor katalogda variantlarni tanlaydi. Narx aniq bo‘lsa ko‘rinadi. Narx kelishiladigan tovar “Narxni so‘rash” deb belgilanadi.
2. “Sotuvchi bilan kelishish” bosilganda mahsulotlar, variantlar, miqdor va izoh bilan qisqa so‘rov ochiladi. Telefon/manzil/chek majburiy emas, chunki hali kelishuv bo‘lmagan.
3. Server so‘rov ID va shu do‘konning Telegram chat bog‘lanishini yaratadi. Mijoz botni hali ochmagan bo‘lsa xavfsiz havola bilan bog‘lanadi. Xabar yuborish ruxsati bo‘lmasa aniq yo‘l ko‘rsatiladi. So‘rov yo‘qolmaydi.
4. Admin Xabarlar va So‘rovlar ro‘yxatida mijoz kartasi, mahsulot fotosi, variant va miqdorni ko‘radi.
5. Sotuvchi mavjudlik, narx, yetkazish va vaqtni kelishadi. Savat tarkibini tahrirlaydi. Kelishuvlar chatda qoladi.
6. “Taklif yuborish” orqali tovarlar, miqdor, chegirma, yakuniy yetkazish, jami, to‘lov siyosati, muddat, amal qilish vaqti aniq ko‘rsatiladi. Taklif serverda versiyalanadi. Mijozga faqat o‘ziga bog‘langan muddati cheklangan havola yoki bot kartasi.
7. Mijoz o‘sha taklifni tasdiqlaydi yoki rad etadi. Zarur bo‘lsa qayta muzokara. Narx/ombor qayta tekshiriladi. O‘zgargan bo‘lsa yangi taklif.
8. **Faqat tasdiqlangan taklifdan buyurtma yaratiladi.** Bron, to‘lov talabi, yetkazish shartlari endi ishga tushadi.
9. Buyurtma — tanlangan to‘lov siyosati va topshirish yo‘li bo‘yicha davom etadi. Chat savdo jarayoniga bog‘lanib qoladi.

- Chatni ochishga, savat yuborishga yoki oddiy “salom”ga buyurtma/sotuv yozib qo‘ymaslik.
- So‘rov yoki yuborilgan taklifning o‘zi hech qanday ombor bronini yaratmaydi.
- Chatdan kelgan “to‘ladim” degan yozuvni pul deb qabul qilmaslik.
- Mijozning roziligisiz kelishilgan narxni avtomatik tasdiqlangan buyurtmaga aylantirmaslik.
- Avvalgi chat matnidan boshqa do‘kon ma’lumotini olib chiqmaslik.

**“Ikkala usul”dagi maslahat.** Savol yoki javob buyurtma, narx taklifi, bron yoki to‘lov talabini yaratmaydi. Xaridor savatni mustaqil tasdiqlaydi. O‘sha savat bo‘yicha buyurtma yaratilgan bo‘lsa, keyingi yozishma shu buyurtmaga bog‘lanadi.

### C. Mahsulotni olganda to‘lov (COD)

**Misol.** shahar ichidagi maishiy mahsulot do‘koni, o‘z kuryeri.

Mijoz → savat/manzil → buyurtmani tasdiqlash → admin qabul qiladi → tayyor → kuryerga biriktiriladi → yo‘lda → topshirildi → pul qabul qilinganini qayd etish → yakun.

- Buyurtma kelganda to‘lov **To‘lanmagan**, COD siyosati bo‘yicha sotuvchi buyurtmani ishga olishi mumkin.
- Kuryer faqat o‘ziga biriktirilgan vazifa va zarur kontaktni ko‘radi. “Naqd olindi” harakati pul summasi, usul, xodim va vaqti bilan alohida yozuv.
- Kuryer pul yig‘ishga vakolatli bo‘lmasa, naqd to‘lov unga topshirilmaydi. Boshqa vakolatli qabul qiluvchi oldindan belgilanadi yoki xaridorga boshqa to‘lov usuli taklif qilinadi. Topshirish va kirim alohida qayd qilinadi.
- Naqd pulning kuryerdan kassaga topshirilishi ichki hisob-kitob. Mijozdan olingan pulni ikkinchi daromad sifatida yozib yubormaslik kerak.
- Mijoz mahsulotni olmasa, sabab va yetkazish natijasi yoziladi. Pul olinmagan bo‘lsa, kirim nol bo‘lib qoladi. Ombor tovar qaytganini alohida tasdiqlaydi.
- Tashqi kuryer COD qabul qilishni qo‘llamasa, kombinatsiya yoqilmaydi.

### D. “Avval kelishish” rejimida individual ish va avans

**Misol.** tort, mebel, buyurtmaga tikiladigan kiyim.

1. Mijoz mahsulot turi, izoh, xohlagan sana va ixtiyoriy rasm bilan so‘rov yuboradi.
2. Admin chatda imkoniyat, o‘lcham, material, muddat va byudjetni aniqlaydi.
3. Sotuvchi narx taklifi yuboradi. Misolda mahsulot 300 000, yetkazish 20 000, jami 320 000 so‘m. Avans 30% (do‘kon qoidasi jami summagami yoki faqat mahsulotgami — taklifda aniq), jami asosida 96 000 so‘m, qoldiq 224 000.
4. Mijoz taklif versiyasini tasdiqlaydi. Buyurtma va avans talabi yaratiladi.
5. Kerakli avans to‘liq qoplanmaguncha buyurtma kutadi. 96 000 so‘mdan 90 000 so‘m tushsa, yana 6 000 so‘m so‘raladi. Avans to‘liq tushib, sotuvchi buyurtmani tasdiqlagach tayyorlash boshlanadi.
6. Tayyorlash muddati, status va kerak bo‘lsa ichki eslatma. Har bir yangilanish uchun mijozga spam yubormaslik.
7. Tayyor bo‘lgach qoldiq to‘lov. Qoldiq oldindan olinishi yoki topshirilganda olinishi taklifda belgilangan.
8. Kelishilgan usulda topshirish va yakunlash.

**Ombor.** Tayyor mahsulot zaxirasi bilan buyurtmaga ishlab chiqariladigan mahsulotni bir xil baholamaslik. V1 da individual so‘rovda tayyor variantga bron yo‘q. Xomashyo/ishlab chiqarish hisobini keyin alohida ishlab chiqish. Agar tayyor narsalar ham qo‘shilsa, faqat ularning variantlari bronlanadi.

**Qo‘shimcha ish.** Dizayn yoki miqdor o‘zgarsa yangi taklif/kelishuv, oldingi haqiqiy to‘lovlar saqlanadi. Qaytariladigan avans shartlarini do‘kon aniq ko‘rsatadi. Platforma avtomatik ravishda “barcha avans qaytarilmaydi” deb belgilamaydi.

### E. Do‘kondan olib ketish

**Misol.** tayyor qandolat yoki mahalliy savdo nuqtasi. Faqat olib ketish faol.

Mijoz → savat → olib ketish filiali/vaqti (agar tanlash mumkin bo‘lsa) → to‘lov siyosati → tasdiqlash → tayyor → mijozga topshirildi → yakun.

- Yetkazish manzili, zona, kuryer, Yandex tugmasi va yetkazish to‘lovi chiqmaydi.
- Filial/olib ketish manzili, ish vaqti va buyurtma raqami aniq.
- Agar do‘konda to‘lov bo‘lsa “Olganda to‘lash” ko‘rsatiladi. Oldindan to‘lov bo‘lsa chek/elektron oqim ishlaydi.
- Olib ketish muddati o‘tsa, sotuvchiga eslatma chiqadi. U xaridor bilan yangi sana kelishadi yoki bekor qilish va kerakli qaytarish tartibini boshlaydi. Bron o‘z-o‘zidan yechilmaydi.

### Yo‘nalishlar bo‘yicha misollar

**Kiyim.** “Atlas” → Kiyim → Tayyor → Rang va o‘lcham → Ikkala usul. Sotuvchi qora M uchun 2 dona, oq M uchun 0 dona kiritadi. Qora M ni xaridor savatdan oladi yoki savol beradi. Oq M uchun sotuv yopiq. So‘rov yoqilgan bo‘lsa, “Qachon keladi?” deb yozishi mumkin. Savol berish qoldiqni kamaytirmaydi.

**Qandolat.** “Rayhon Cakes” → Qandolat → Buyurtma tushgach → Sana → Avval kelishish. Xaridor 12 kishilik tort, sana va ixtiyoriy rasm yuboradi. Sotuvchi bo‘sh vaqtni tekshiradi va aniq taklif beradi. Mijoz qabul qilgach buyurtma yaratiladi. Avans shart bo‘lsa, tasdiqlanmaguncha tayyorlash boshlanmaydi. Vaqt oralig‘i tizimda boshqarilsa, oxirgi joy ikki marta band qilinmaydi.

**Mebel.** “Usta” → Mebel → Buyurtma tushgach → Avval kelishish. Mahsulot o‘rniga “Shkaf uchun hisob-kitob” shakli yetadi. Xaridor o‘lcham va materialni bilganicha kiritadi. Sotuvchi o‘lchov, narx, muddat va o‘rnatishni kelishadi. Birinchi murojaatda mijozdan chek yoki uy manzili so‘ralmaydi. Material o‘zgarsa, avvalgi to‘lovlar saqlangan holda yangi shartlar tasdiqlanadi.

<a id="s8"></a>

## 8. Holatlar va keyingi amal

### So‘rov va narx taklifi

“Taklif yuborish” faqat `sales_mode=quote`, do‘kon `live`, tegishli ruxsat va savdo shartlari tayyor bo‘lganda ishlaydi. Mijoz ham faqat o‘z do‘konidagi o‘ziga tegishli amaldagi taklifni qabul qiladi. Oddiy yozishma uchun bu shartlar buyurtma yaratish huquqini bermaydi.

| Hodisa | Natija | Qat’iy shart |
|---|---|---|
| Mijoz yozdi | So‘rov ochildi yoki mavjud chat davom etdi | Bron, buyurtma, to‘lov talabi yo‘q |
| Sotuvchi taklif tayyorladi | `requested → quoted` | Narx, miqdor, muddat, to‘lov va topshirish, amal muddati va versiya tayyor |
| Shartlar yangilandi | Yangi `quoted` versiyasi | Avvalgi versiya qabul qilinmaydi. Yangi rozilik kerak |
| Rad etildi yoki muddat tugadi | `rejected` yoki `expired` | Buyurtma yo‘q. Davom ettirish uchun amaldagi yangi taklif kerak |
| Mijoz joriy taklifni qabul qildi | `accepted` va bitta `pending` buyurtma | Mijoz, do‘kon, versiya, muddat, shartlar va zarur resurslar bir operatsiyada tekshiriladi. Takror tasdiq o‘sha buyurtmani qaytaradi |
| Sotuvchi buyurtmani ishga oldi | `confirmed`, tegishli taklif `converted` | Kerakli tushum va mavjudlik tasdiqlangan. Ishlab chiqarish talab etilsa bitta vazifa ochiladi |

Taklif qabul qilingach pul kelmasa, buyurtma kutish siyosati bo‘yicha boshqariladi. Taklifga ikkinchi buyurtma ochilmaydi. Suhbatni yopish buyurtmani bekor qilmaydi. Buyurtma tugagach ham suhbat davom etishi mumkin.

### Buyurtma

| Holat | UI nomi | O‘tish shartlari |
|---|---|---|
| pending | Yangi / Tasdiqlash kutilmoqda | Yaroqli buyurtma va shartlarning saqlangan nusxasi. To‘lov/ombor talablari alohida |
| confirmed | Tasdiqlandi | Sotuvchi qabul qilgan va kerakli oldindan to‘lov/avans qoplangan. COD uchun oldindan pul talab qilinmaydi |
| processing | Tayyorlanmoqda | Tasdiqlangan, xodim amali. Tezkor mahsulotda o‘tkazib yuborilishi mumkin |
| ready | Tayyor | Mahsulot tayyor. Topshirish yo‘li va qoldiq to‘lov sharti ko‘rinadi |
| completed | Yakunlandi | Topshirish tasdiqlangan, to‘lov to‘liq va ortiqcha pul masalasi hal qilingan, ombor va yetkazish amallari yakunlangan |
| cancelled | Bekor qilindi | Sabab qayd etiladi. Faqat chiqmagan tovar broni bo‘shatiladi. Yo‘ldagi tovar uchun qaytarish nazorati, tushgan pul uchun hisob-kitob ochiladi |

Oldindan to‘lov talabi bajarilmaguncha ishni boshlash bloklanadi. Yakunlangan yoki bekor qilingan buyurtma qayta ochilmaydi. Zarur bo‘lsa alohida qaytarish yoki yangi buyurtma yaratiladi.

Ruxsatli asosiy ketma-ketlik — `pending → confirmed → processing → ready → completed`. Tez tayyor mahsulotda `confirmed → ready` mumkin. Bekor qilish dastlabki to‘rt holatdan, sabab va vakolat tekshirilib, mahsulot mijozga topshirilishidan oldin bajariladi. Tovar allaqachon mijozga topshirilgan bo‘lsa qaytarish jarayoni boshlanadi. Ishlab chiqarish vazifasi `queued → active → review → ready` bo‘yicha yuradi. Tekshiruvdan qayta ishlashga yuborishda sabab yoziladi.

### Pul va urinish holatlari

| Hisob | Holatlar | Asos |
|---|---|---|
| Buyurtma to‘lovi | `unpaid / partial / paid` va alohida ortiqcha summa | Tasdiqlangan harakatlar va amaldagi majburiyat |
| Alohida urinish | `created / pending / pending_review / succeeded / rejected / expired / unknown` | Dalil, tekshiruvchi yoki provayder natijasi |
| Pul qaytarish | `requested / pending / succeeded / failed / unknown` | Dastlabki kirimga bog‘langan mustaqil amal |
| Qaytarilgan ulush | `none / partially_refunded / refunded` | Haqiqatan qaytarilgan jami summa |

Avans 96 000 so‘m tushgach, 224 000 so‘mlik qoldiq dalili rad etilsa, avans saqlanadi. Ekranda tasdiqlangan tushum, hozir to‘lanadigan summa, umumiy qoldiq va oxirgi urinish natijasi alohida ko‘rinadi.

### Topshirish

| Usul | Holat ketma-ketligi |
|---|---|
| Olib ketish | Kutilmoqda → Olib ketishga tayyor → Topshirildi |
| O‘z kuryeri | Rejalashtirilmagan → Biriktirilgan → Yo‘lda → Topshirildi yoki Muvaffaqiyatsiz → Qaytmoqda → Qaytarildi |
| Tashqi yetkazish | Kutilmoqda → Yetkazuvchi tasdiqlandi (qo‘lda yoki haqiqiy API orqali) → Yo‘lda → Topshirildi / Muammo |

Tashqi oynani ochish — statusni “yo‘lda”ga o‘tkazish uchun yetarli emas. Kuryer chaqirish bekor qilinsa yoki app ochilmasa, buyurtma ready bo‘lib qoladi.

### Operatorga ko‘rsatiladigan amal

| Buyurtma | To‘lov | Topshirish | Adminning navbatdagi amali |
|---|---|---|---|
| Yangi | Tekshirilmoqda | Boshlanmagan | Chekni tekshirish |
| Yangi | Avans qisman tushdi | Boshlanmagan | Faqat yetishmagan avansni so‘rash |
| Yangi | Avans to‘liq qoplandi | Boshlanmagan | Zaxira yoki muddatni tekshirib, buyurtmani tasdiqlash |
| Yangi | To‘landi | Boshlanmagan | Buyurtmani tasdiqlash |
| Tasdiqlandi | To‘lanmagan (COD) | Boshlanmagan | Tayyorgarlik |
| Tayyor | Qisman (avans) | Kutilmoqda | Qoldiqni so‘rash/yetkazish shartiga qarash |
| Tayyor | To‘landi | Yo‘lda | Yetkazish natijasini kutish |
| Tayyor | To‘lanmagan (COD) | Topshirildi | Pul qabul qilinganini tasdiqlash |
| Yakunlandi | To‘landi | Topshirildi | Tarix / qaytarish |
| Bekor qilindi | Qisman | Qaytish holatiga qarab | Qaytarish majburiyati bilan ishlash |

Asosiy ro‘yxatda bitta keyingi amal ajratiladi. Tafsilotlarda buyurtma, to‘lov va topshirish alohida ko‘rinadi. Agar natija noaniq bo‘lsa, avval tekshiruv ko‘rsatiladi.

<a id="s9"></a>

## 9. Ombor, bron, muddatlar va kalendar

### Zaxiraning harakati

| Voqea | Tayyor mahsulot | Buyurtmaga tayyorlanadigan mahsulot |
|---|---|---|
| Savat, so‘rov yoki yuborilgan taklif | Miqdor tekshirilishi mumkin, bron yo‘q | Istalgan sana yoziladi. Mijozga kafolat berilmaydi |
| Xaridor tasdiqladi | Variant va miqdor tekshiriladi, buyurtma bilan bitta tranzaksiyada vaqtli bron | Kelishilgan muddat saqlanadi. Boshqariladigan vaqt oralig‘i bo‘lsa, quvvat atomik tekshiriladi va band qilinadi |
| Sotuvchi tasdiqladi | Bron mustahkamlanadi | Tegishli tayyorlash vazifasi ochiladi |
| Kuryerga yoki bevosita xaridorga jismoniy topshirildi | Shu paytda bir marta chiqim yoziladi. Jismoniy qoldiq va tegishli faol bron bir xil miqdorga kamayadi | Tayyor mahsulot sifatida omborga kiritilmagan individual ish uchun sun’iy chiqim yaratilmaydi |
| Bekor qilish | Chiqmagan miqdor bo‘shatiladi. Chiqib ketgan tovar qaytmaguncha sotilmaydi | Bo‘shatish mumkin bo‘lgan vaqt qaytariladi. Boshlangan ish xodim ko‘rigiga tushadi |
| Qaytarish | Faqat qabul qilingan va sotishga yaroqli miqdor zaxiraga qaytadi | Individual ishning qaytarilishi alohida hal qilinadi |

**Erkin miqdor = sotishga yaroqli jismoniy qoldiq − faol bronlar.** Har bir do‘kon, ombor va variant alohida hisoblanadi. Bir dona qolganida ikkita parallel xariddan bittasi muvaffaqiyatli tugaydi. Chiqim sotuv yakunlanganda takrorlanmaydi. Qisman tahrirda miqdor farqi va yangi versiya birga tekshiriladi.

**Chiqim qachon yoziladi?** Olib ketishda sotuvchi mahsulotni mijozga berganini tasdiqlaydi. Yetkazishda mahsulot o‘z kuryeriga yoki tashqi kuryerga topshirilgan payt qayd qilinadi. Kuryerni tanlash, chaqirish, yorliq chiqarish, buyurtmani “Tayyor” qilish yoki pul tushishi chiqim yaratmaydi. Kuryer mijozga berganda takroriy chiqim bo‘lmaydi.

**Bir dona bo‘yicha misol.** Omborda 5 dona, 1 dona bron, erkin miqdor 4 dona. Kuryerga topshirilgach omborda 4 dona, bron 0, erkin miqdor hamon 4 dona. Yetkazish muvaffaqiyatsiz bo‘lsa, qaytayotgan dona omborga jismonan kelib, sotishga yaroqli deb qabul qilingachgina erkin miqdor 5 ga qaytadi. Shikastlangan tovar alohida ajratiladi. Omborga qaytmasdan boshqa kuryerga topshirish yangi chiqim yaratmaydi.

### Sotuvchi sozlaydigan oltita muddat

Quyidagi qiymatlar pilot uchun boshlang‘ich taklif. Egasi yoki vakolatli xodim ularni **Sozlamalar → Savdo jarayoni → Muddatlar** bo‘limida o‘zgartiradi. Musbat muddat, birlik, boshlanish va tugash vaqti hamda qoida versiyasi saqlanadi. Tizim vaqtni serverda hisoblaydi, sotuvchi va xaridorga do‘konning vaqt mintaqasida aniq sana va soatni ko‘rsatadi.

| Hodisa | Boshlang‘ich muddat | Qachondan hisoblanadi | Muddati tugasa |
|---|---|---|---|
| Naqd to‘lovli buyurtmaning vaqtli broni | **24 soat** | Xaridor tasdiqlab, oldindan pulsiz buyurtma `pending` bo‘lganda | Hali tasdiqlanmagan, muammosiz va pulsiz buyurtma bekor qilinadi. Vaqtli bron bir marta bo‘shaydi |
| Oddiy bank o‘tkazmasini kutish | **15 daqiqa** | To‘lov talabi yaratilib, rekvizitlar xaridorga ko‘rsatilganda | Himoya bo‘lmasa, talab yopiladi, kutilayotgan buyurtma bekor qilinadi va vaqtli bron bo‘shaydi |
| To‘lov dalilini tekshirish | **24 soat** | Birinchi yaroqli dalil serverda qabul qilinganda | Mas’ulga kechikkan tekshiruv vazifasi chiqadi. Pul tekshirilmaguncha avtomatik bekor qilish va bronni bo‘shatish taqiqlanadi |
| Narx taklifining amal qilishi | **3 kun** | Joriy versiya mijozga yuborilganda | Qabul qilinmagan taklif `expired` bo‘ladi. Davom etish uchun yangi versiya kerak |
| Individual ishning avansi yoki to‘liq oldindan to‘lovini kutish | **24 soat** | Mijoz taklifni qabul qilib, avans yoki to‘liq oldindan to‘lov talabi yaratilganda | Tushum, tekshiruv va noaniq urinish bo‘lmasa kutilayotgan buyurtma bekor qilinadi, vaqtli resurslar bo‘shaydi |
| Tayyor mahsulotni olib ketish | **48 soat** | Olib ketish buyurtmasi `ready` bo‘lganda yoki kelishilgan olish vaqti keyinroq bo‘lsa, o‘sha paytdan | Sotuvchiga vazifa chiqadi. U qayta kelishadi yoki asosli bekor qilishni boshlaydi. Bron avtomatik bo‘shamaydi |

### Bir nechta muddat to‘qnashganda

1. **Taklif va buyurtma.** 3 kun pilotda ketma-ket 72 soat. Qabul qilingan versiyaning taklif muddati yakunlangan hisoblanadi. Shundan so‘ng buyurtmaning o‘z muddati ishlaydi. Individual ishning avansi yoki to‘liq oldindan to‘lovi bank o‘tkazmasi bilan to‘lansa ham 24 soat beriladi. Undan qisqa 15 daqiqalik oddiy o‘tkazma muddati parallel ishlamaydi.
2. **Tekshiruv.** Muddat ichida dalil kelsa, tekshiruv muddati ustun bo‘ladi. Bir xil dalilni qayta yuklash muddatni uzaytirmaydi. Dalil rad etilib, tushum yo‘qligi aniqlanganidan keyin quyidagi qoida amal qiladi. Xaridorga dalilni qayta yuborish uchun bir marta 1 soat beriladi, bron shu vaqtda saqlanadi. 1 soat rad etilgan paytdan boshlanadi. Asl muddatdan ko‘proq vaqt qolgan bo‘lsa, o‘sha muddat amal qiladi. Keyingi imkoniyat faqat sotuvchining qayd etilgan qarori bilan beriladi. Bu qat’iy qoida. Sotuvchi sozlaydigan oltita muddatga yettinchi muddat qo‘shilmaydi.
3. **Himoyalangan holatlar.** Har qanday tasdiqlangan kirim, ochiq dalil tekshiruvi, noaniq to‘lov yoki sotuvchi tasdiqlagan buyurtma avtomatik bekor qilishni to‘xtatadi. Hatto avans qisman kelgan bo‘lsa ham bron saqlanadi. Muddatdan o‘tgan holat mas’ul ro‘yxatida sababi va keyingi amali bilan turadi. Sotuvchi tushumni tekshiradi, muddat beradi yoki qaytarish tartibi bilan bekor qiladi.
4. **Bir vaqtda kelgan hodisalar.** Vaqt yetganda server shu buyurtmani qayta o‘qib, holat, muddat versiyasi, tushum va tekshiruvlarni bitta tranzaksiyada tekshiradi. Faqat `pending` buyurtma, tugagan amaldagi muddat va himoya yo‘qligi birga tasdiqlansa bekor qilish hamda bronni bo‘shatish birga bajariladi. Takroriy ish ikkinchi marta zaxira qo‘shmaydi.
5. **Kech tushgan pul.** Buyurtma yopilganidan keyingi haqiqiy tushum ham qayd etiladi. Buyurtma avtomatik qayta ochilmaydi. Qoldiq va quvvat qayta tekshiriladi. Mijoz bilan yangi buyurtma yoki pulni qaytarish kelishiladi. Avvalgi kirim ikki marta hisoblanmaydi.
6. **Sozlama almashishi.** Yangi muddat faqat yangi qoida bilan yaratilgan taklif yoki buyurtmaga qo‘llanadi. Mavjud muddatni alohida uzaytirishda sabab, avvalgi va yangi vaqt hamda bajaruvchi yoziladi. Eskirgan taymer hech qanday amal bajarmaydi.

**Kalendar.** Sana “So‘ralgan” va “Kelishilgan” qiymatlarga ajratiladi. Filial vaqt mintaqasi, ish vaqti, bayramlar, tayyorlash muddati, band qilingan miqdor va mavjud quvvat tekshiriladi. V1 da avtomatik kalendar yo‘q bo‘lsa, sotuvchi muddatni qo‘lda tasdiqlaydi. Bunday sanani real vaqtda kafolatlangan bo‘sh joy sifatida ko‘rsatish taqiqlanadi. Boshqariladigan vaqt oralig‘i bo‘lsa ikki parallel so‘rov oxirgi joyni birga ololmaydi.

<a id="s10"></a>

## 10. To‘lov, hisob va qaytarish

### Bank o‘tkazmasi va dalil

- Vakolatli xodim do‘konning tekshirilgan rekvizitlarini biriktiradi. Buyurtmada tegishli hisob versiyasi va ruxsat etilgan ko‘rinishi saqlanadi. Eskirgan yoki xavfli rekvizitga to‘lash to‘xtatiladi.
- Fayl turi va hajmi tekshiriladi. To‘lov dalili yopiq saqlanadi. Umumiy havola, log yoki boshqa do‘kon orqali unga kirib bo‘lmaydi.
- Bank tushumi, summa, valyuta va tegishli buyurtma moslashtiriladi. Rasmning o‘xshashligi faqat tekshiruv uchun signal. Aniq tranzaksiya raqami bir xil tushumni qayta kiritishga yo‘l qo‘ymaydi.
- Tasdiqlashda xodim vakolati, dalilning joriy holati, do‘kon va buyurtma birga tekshiriladi. Bitta kirim, yangilangan hisob va audit bitta tranzaksiyada yoziladi. Ikkinchi xodim amaldagi natijani oladi.
- Rad etish sababi xaridorga tushunarli bo‘ladi. Dalil rad etilsa ham haqiqiy pul kelgan bo‘lishi mumkin. Solishtirmasdan ikkinchi to‘lov so‘ralmaydi. Tushum yo‘qligi aniqlansa, xaridor dalilni rad etilgan paytdan boshlab bir marta 1 soat ichida qayta yuborishi mumkin. Bron shu vaqtda saqlanadi. Asl muddatdan 1 soatdan ko‘proq vaqt qolgan bo‘lsa, o‘sha muddat amal qiladi. Keyingi imkoniyat faqat sotuvchining qayd etilgan qarori bilan beriladi.

### Summalar

Tizim barcha summalarni serverda valyutaning eng kichik birligidagi butun sonlarda saqlaydi. **UZS avansi butun so‘mgacha bir marta yaxlitlanadi.** Foizli avansda hisoblash bazasiga foiz qo‘llangach, 50 tiyindan kichik qism pastga, 50 tiyin va undan kattasi yuqoriga yaxlitlanadi. Qat’iy avansni faqat butun so‘mda kiritish mumkin. Boshqa pul harakatlari o‘zboshimchalik bilan yaxlitlanmaydi.

- 100 001 so‘m × 30% = 30 000,30 so‘m. Avans 30 000 so‘m, qoldiq 70 001 so‘m.
- 100 005 so‘m × 30% = 30 001,50 so‘m. Avans 30 002 so‘m, qoldiq 70 003 so‘m.
- Qoldiq har doim jamidan yaxlitlangan avansni ayirish bilan olinadi. Yaxlitlangan avans nol yoki jamiga teng bo‘lib qolsa, sotuvchi foizni yoki to‘lov shartini o‘zgartiradi. Mijoz yuborgan hisob yakuniy qiymat sifatida olinmaydi.

### Avans, kam tushgan va ortiqcha pul

**Asosiy farq.** Hozir talab qilinadigan pul va buyurtma bo‘yicha jami qarz alohida. Avans bosqichida hozirgi talab `max(avans − shu buyurtmaga hisoblangan sof tushum, 0)`. To‘liq oldindan to‘lashda maqsad jami summa, olganda to‘lashda esa topshirishgacha oldindan talab nol. Qoldiq muddati kelganda amaldagi qarz talab qilinadi.

**Bir xil 320 000 so‘mlik buyurtma uchun mustaqil misollar.** Jami summadan 30% avans tanlangan. Quyidagi har bir qator bitta alohida holatni ko‘rsatadi.

| Haqiqiy kirim | Hozir so‘raladi | Jami qarz | Natija |
|---|---|---|---|
| 0 so‘m | 96 000 so‘m | 320 000 so‘m | Avans kutiladi |
| 90 000 so‘m | 6 000 so‘m | 230 000 so‘m | 90 000 kirimga yoziladi. Buyurtma `pending`, ishlab chiqarish yopiq |
| 90 000 + 6 000 so‘m | 0 so‘m | 224 000 so‘m | Ikki alohida kirim. Sotuvchi buyurtmani tasdiqlashi mumkin |
| 100 000 so‘m | 0 so‘m | 220 000 so‘m | Avansdan ortiq 4 000 so‘m shu buyurtmaning keyingi to‘lovini kamaytiradi |
| 325 000 so‘m | 0 so‘m | 0 so‘m | Majburiyatdan ortgan 5 000 so‘m qaytarish uchun ajratiladi. Masala hal bo‘lguncha yakunlash yopiq |

Kassir faqat haqiqatda tushgan summani tasdiqlaydi. To‘lov dalilida boshqa summa yozilgan bo‘lsa, farq tekshiruvga chiqariladi. Qoldiqni to‘lash uchun alohida urinish yaratiladi. Bir xil bank operatsiyasi qayta ishlatilmaydi. Xaridorga “90 000 so‘m olindi. Avans uchun yana 6 000 so‘m kerak” deb ko‘rsatiladi.

### Moliyaviy hisob formulalari

| Ko‘rsatkich | Hisoblash |
|---|---|
| Dastlabki jami | Mahsulotlar − chegirmalar + mijoz to‘laydigan yetkazish + oldindan ko‘rsatilgan boshqa haq |
| Amaldagi majburiyat | Dastlabki jami + tasdiqlangan qo‘shimchalar − tasdiqlangan kamaytirishlar. To‘liq bekor qilishda qaytarilishi kerak bo‘lgan qism chiqariladi |
| Sof tushum | Tasdiqlangan kirimlar − bajarilgan pul qaytarishlar |
| Xaridor qarzi | `max(majburiyat − sof tushum, 0)` |
| Xaridorga qaytarilishi kerak | `max(sof tushum − majburiyat, 0)` |
| Yangi qaytarishga ochiq summa | Qaytarilishi kerak bo‘lgan summadan boshlangan, ammo natijasi noma’lum yoki kutilayotgan qaytarishlar ayriladi. Manfiy qiymatga yo‘l qo‘yilmaydi |

**Nazorat misoli.** 320 000 so‘mlik buyurtma to‘liq to‘langan. 70 000 so‘mlik mahsulot qaytarilishi tasdiqlansa, majburiyat 250 000 so‘m bo‘ladi. Pul yuborilguncha sotuvchining qaytarish majburiyati 70 000 so‘m. Pul qaytgach sof tushum 250 000 so‘m, ikki tomonning qarzi nol. Eski 320 000 so‘mlik jami xaridorga yangi qarz chiqarmaydi.

### Qisman qaytarish

Besh dona bir xil mahsulotning bittasi qaytsa, faqat o‘sha qator bo‘yicha bitta dona va unga tegishli chegirma ulushi hisoblanadi. Qolgan to‘rttasining savdosi saqlanadi. Yetkazish haqini qaytarish kelishilgan shartlar va amaldagi talablarga ko‘ra alohida qayd qilinadi. Qaytarilgan va ochiq qaytarishdagi jami miqdor sotilgan miqdordan oshmaydi. Pul yuborilgani ombor kirimi uchun yetarli asos bo‘lmaydi.

### Moliyaviy tarix

Kirim, qaytarish, tuzatish va provayder komissiyasi alohida qayd qilinadi. Eski harakat o‘chirilmaydi. Tuzatish dastlabki yozuvga bog‘lanadi. Qaytarish har bir asl kirimning ishlatilmagan qismi bilan cheklanadi. Bir vaqtning o‘zida ikki xodim bir pulni qaytara olmaydi. Tovar qaytishi va pul qaytishi mustaqil tasdiqlanadi. Yakunlangan buyurtma qaytarish uchun qayta ochilmaydi.

### CLICK va keyingi xizmatlar

Provayderdan kelgan xabar tegishli rasmiy shartnomaga muvofiq tekshiriladi. Ulanish, hisob, tranzaksiya, summa, valyuta va buyurtma mos bo‘lishi shart. Brauzerning qaytish sahifasi yoki skrinshot to‘lovni tasdiqlamaydi. Tijoratchi V1 da do‘konlar pulini yagona umumiy hamyonda saqlamaydi. Har bir sotuvchining pul qabul qilish modeli va shartnomasi alohida tekshiriladi.

<a id="s11"></a>

## 11. Yetkazish, manzil va kuryer

### Xaridor manzili

- Mijoz ism, telefon va manzilni kiritadi. Boshqa odamga yetkazish uchun alohida oluvchi ismi/telefon.
- Xarita bilan qo‘lda nuqta yoki faqat mijoz bosganda bir martalik GPS. Joylashuvga ruxsat bermasa matnli manzil bilan davom etish.
- Nuqta tanlanmagan yoki aniqligi past bo‘lsa aniq belgi. Koordinata manzilning haqiqatda to‘g‘ri ekanini kafolatlamaydi.
- Eski manzil yoki oluvchi o‘zgarsa nuqta qayta tasdiqlanadi. Bir xil ismli odamlar telefon va ichki ID orqali farqlanadi.
- Koordinatalar faqat tegishli do‘kon, ruxsatli do‘kon xodimi, biriktirilgan kuryer va xaridorning o‘z buyurtmasiga ochiq. Ro‘yxatlar, loglar yoki ommaviy linklarda yo‘q.
- Xarita fayli mavjud bo‘lmasa xarita tugmasi yashirinadi, buyurtma berish ishlashda davom etadi. Xarita fayli va mobil tarmoq testi amaliy foydalanishga chiqarishdan oldin shart.

### Birinchi to‘liq savdo sinovidan keyin · Yandex va boshqa tashqi xizmatlar

1. Admin buyurtma tayyor bo‘lganda “Yandex’da ochish” tugmasini ko‘radi.
2. Avval buyurtma manzili, agar mavjud bo‘lsa, tasdiqlangan nuqta va oluvchi kontaktini tekshiradi.
3. Ruxsatli tashqi havola orqali tegishli manzil/yo‘nalishni ochish. Kerakli ma’lumotni xavfsiz nusxalash. Oddiy xarita havolasiga telefon yoki shaxsiy ma’lumotni query sifatida qo‘shmaslik.
4. Sotuvchi Yandex ilovasida yetkazish turini, haqiqiy narxni va chaqirishni o‘zi tasdiqlaydi. Platforma avtomatik taxi chaqirishni va’da qilmaydi.
5. “Yetkazuvchiga berdim” amali faqat haqiqatda topshirgandan keyin. Admin tashqi buyurtma raqamini (ixtiyoriy) kiritishi mumkin.

**V2.** Yandex Delivery API yoki boshqa rasmiy hamkor integratsiyasi alohida texnik/merchant tekshiruvidan so‘ng. Hisoblangan narx → sotuvchi tasdiqlashi → yetkazish yaratish → callback/status → bekor qilish yoki qaytarish. API imkoniyatlari, narx, avtomatik jo‘natish va tijoriy foydalanish shartlari oldindan tekshirilmasdan va’da qilinmaydi.

### O‘z kuryeri

Kuryer faqat o‘z vazifasining qisqa raqami, manzili, aloqa ma’lumoti, xaritasi va holatini ko‘radi. Vakolatiga qarab to‘lov qoldig‘i va “Topshirildi / Yetkazilmadi” amallari beriladi. Kuryer almashtirilganda avvalgi xodim kontaktni ko‘ra olmaydi.

Har jo‘natmaning o‘z identifikatori, manzil versiyasi, biriktirilgan xodimi va holat tarixi bo‘ladi. Yetkazish muvaffaqiyatsiz bo‘lsa sabab yoziladi. Qayta urinish yangi vazifa sifatida avvalgisiga ulanadi. V1 da ayni buyurtma uchun bir vaqtda ikki faol jo‘natma yo‘q. Qaytish yo‘lidagi tovar omborga yetib kelgan deb hisoblanmaydi.

<a id="s12"></a>

## 12. Kundalik boshqaruv va bildirishnomalar

### Bugungi ishlar

Bosh sahifada yangi so‘rovlar, javobsiz suhbatlar, to‘lov tekshiruvi, tasdiq kutayotgan buyurtmalar, bugun tayyorlanadigan ishlar, topshirishga tayyor buyurtmalar, muddati o‘tgan bronlar, noaniq tranzaksiyalar va qaytarishlar turadi. Har biri tegishli filtrga olib boradi. Davr va do‘kon bo‘yicha buyurtmalar qiymati, yakunlangan sotuv, tasdiqlangan kirim, qaytarish va sof tushum alohida ko‘rsatiladi.

### Buyurtmalar va xabarlar

- Ro‘yxatda raqam, mijoz, sana, summa, asosiy holat, to‘lov va keyingi amal ko‘rinadi. Mijoz, sana, holat, to‘lov va olish usuli bo‘yicha qidirish mumkin. Telefonda kartalar gorizontal aylantirishni talab qilmaydi.
- Tafsilotlarda mahsulotlar, rasm, variant, miqdor, jami, avans, qoldiq, dalillar, manzil, xarita, chat, tarix, mas’ul va ruxsat etilgan qaytarish yoki bekor qilish amali bo‘ladi.
- Kompyuterda suhbatlar ro‘yxati, chat va mijoz tafsilotlari yonma-yon turadi. Telefonda ro‘yxatdan suhbat ochiladi va ortga qaytiladi. “Taklif yuborish” faqat “Avval kelishish” rejimida va buyurtmalar ochiq bo‘lganda ko‘rinadi. “Ikkala usul”da faqat savol-javob va savatga qaytish mavjud. Qayta buyurtmada eski tarkib yangi savatga ko‘chadi va yangi narx tekshiriladi.
- “Savdo jarayoni” sozlamalarida profil, ruxsatli xizmatlar, to‘lov sharti, tarif, muddat, mijoz ko‘radigan ko‘rinish va o‘zgarish ta’siri chiqadi. Yashirilgan menyu kirish huquqini o‘zgartirmaydi.

### Telegram xabarlari

- So‘rovga javob, taklif, buyurtma, to‘lov tekshiruvi, tayyorlik va haqiqiy topshirish kabi muhim voqealargina yuboriladi. Reklama roziligi alohida.
- Xabar do‘konga tegishli bot va tasdiqlangan mijozga bog‘lanadi. Xizmat xabarni qabul qilgani mijoz o‘qiganini anglatmaydi. Rasmlar faqat ruxsat va saqlash muddatiga muvofiq beriladi.
- Voqea, oluvchi va kanal takrorlari nazorat qilinadi. Yuborish natijasi noaniq bo‘lsa, qayta urinishda takrorlanish ehtimoli qayd qilinadi. Bot xatosi buyurtma va to‘lov yozuvlarini bekor qilmaydi. Mini App ichidagi holat saqlanadi.

<a id="s13"></a>

## 13. Ma’lumotlar modeli va tranzaksiyalar

Quyidagi nomlar mantiqiy obyektlarni bildiradi. Mavjud jadval va modullar ushbu qoidalarga mos bo‘lsa saqlanadi, mos bo‘lmasa o‘zgartiriladi. Har bir do‘konga oid yozuv tashkilot va do‘kon doirasida tekshiriladi. Filial va ombor huquqlari tegishli joyda qo‘shimcha tekshiriladi.

| Obyekt | Zarur ma’lumot va bog‘lanish |
|---|---|
| Account / Organization / Store / Membership | Egasi, tashkilot, do‘kon, xodim, rol va filial. Egalik limiti akkaunt bo‘yicha, xodimlik esa har do‘kon bo‘yicha hisoblanadi |
| DeadlinePolicy / Deadline | Oltita sozlanadigan davomiylik, versiya, boshlanish hodisasi, tugash vaqti, holat, uzaytirish sababi va mas’ul |
| StoreSetup / StoreSalesPolicy | Egasi, qoralama bosqichi, yo‘nalish, javoblar, qo‘lda tanlangan modullar, asosiy yo‘l, maslahat, nashr holati, amaldagi versiya |
| BotBinding / LaunchCheck | Bot IDsi, do‘kon, ulagan ega, maxfiy kalitga havola, sinov turi va natijasi, tekshirilgan versiya |
| Provider / StoreConnection | Tur, barqaror kod, adapter versiyasi, imkoniyatlar, muhit, alohida hisob, ruxsat va sog‘lomlik holati |
| MethodRule / RateQuote | Ulanish, filial, hudud, usul, siyosat va cheklovlar, tashqi tarif IDsi, narx, valyuta, amal muddati |
| Product / Variant / Slot | Mahsulot turi, variant qiymatlari, SKU, qoldiq manbai, tayyorlash muddati, vaqt oralig‘i va sig‘im |
| CustomerProfile / Conversation | Do‘kon bo‘yicha mijoz, rozilik, manzil versiyalari, oluvchi va suhbat |
| Cart / Inquiry / QuoteVersion | Savat tarkibi, so‘rov, izoh va fayl, taklif versiyasi, shartlar, muddat, qabul qilgan shaxs va vaqt |
| Order / TermsSnapshot | Mijoz, manba, taklif versiyasi, qatorlar, narx, chegirma, avans bazasi, yaxlitlangan avans, muddatlar versiyasi, olish va to‘lov shartlari, oferta versiyasi, rozilik, buyurtma versiyasi |
| Reservation / InventoryMove / ProductionTask | Variant yoki vaqt, miqdor, muddat, bron, chiqimga asos bo‘lgan topshirish hodisasi va miqdor, qaytish, ishlab chiqarish bosqichi va mas’ul |
| PaymentAttempt / Evidence / LedgerEntry | Buyurtma, bosqich, alohida urinish, yopiq dalil, summa, valyuta, xizmat hisobi, tashqi ID, tasdiq va vaqt |
| Return / Refund | Qaytarilgan qatorlar, sabab, holat, asl kirim, miqdor, qaytarish kaliti va moliyaviy natija |
| Fulfillment / Shipment | Topshirish turi, oluvchi, manzil versiyasi, nuqta, kuryer, ulanish, tashqi raqam, holat va qaytish |
| Inbox / Outbox / Audit | Kiruvchi va chiquvchi voqea kaliti, tashkilot, do‘kon, obyekt, bajaruvchi, vaqt, sabab va niqoblangan o‘zgarish |

**Chegaralar.** Bitta buyurtmaga bir nechta to‘lov urinishlari, qisman kirimlar va qaytarishlar bog‘lanishi mumkin. Yangi urinish oldingisini ustidan yozmaydi. Shartlarda tanlangan usul saqlanadi, har bir haqiqiy operatsiya aynan o‘zi ishlatgan ulanishga bog‘lanadi. Bot, katalog, xizmat yoki narxdagi o‘zgarish avvalgi buyurtmani qayta hisoblamaydi.

**Bir operatsiyada bajariladigan ishlar**

1. Mijoz tasdig‘i, tegishli taklif versiyasi, buyurtma, zarur bronlar va voqea yozuvi birga saqlanadi. Bittasi bajarilmasa qolganlari tasdiqlanmaydi.
2. Tushum tasdig‘i, moliyaviy qayd, hisob yangilanishi va audit birga saqlanadi. Tashqi xabar yuborish navbatda bajariladi.
3. Buyurtmani tasdiqlash, bronni mustahkamlash va zarur ishlab chiqarish vazifasini ochish bitta tranzaksiyada bajariladi.
4. Takroriy kalit va bir xil mazmun avvalgi natijani qaytaradi. Xuddi shu kalit boshqa mazmunda kelsa ziddiyat qaytariladi. Eskirgan versiya bilan tahrir amaldagi qiymatni bosib ketmaydi.
5. Ombor chiqimi uchun do‘kon, buyurtma qatori va jismoniy topshirish hodisasi birga tekshiriladi. Topshirish, chiqim va tegishli bronning yopilishi bitta tranzaksiyada saqlanadi. Qayta yetkazish uchun avvalgi jismoniy harakatlar tekshiriladi.
6. Do‘kon yaratish va egalikni o‘tkazishda maqsadli egaga belgilangan limit tekshiriladi. Xodimning o‘z tashkilotidan tashqaridagi roli unga boshqa do‘kon ma’lumotlarini ko‘rishga ruxsat bermaydi.

<a id="s14"></a>

## 14. Ruxsatlar va ma’lumotlarni himoyalash

| Rol | Amal doirasi |
|---|---|
| Egasi | Do‘kon, rollar, xizmatlar, savdoni ochish va qaytarish vakolati |
| Operator | So‘rovlar, chat, taklif, buyurtmani qabul qilish va tayyorlash |
| Kassir | Dalilni tekshirish, pul olish va tegishli hisobotlar |
| Omborchi | Bron, chiqim, qaytgan tovarni tekshirish va kirim |
| Kuryer | O‘ziga biriktirilgan vazifa, zarur aloqa va yetkazish holati. Naqd yig‘ishga alohida vakolat |
| Superadmin | Platforma va xizmatlar katalogi, monitoring. Do‘kon ichiga faqat asoslangan, qayd etilgan ruxsat bilan |

Bir odam bir nechta rolga ega bo‘lishi mumkin. Har bir server amali, navbatdagi vazifa, fayl va tashqi xabar do‘kon chegarasini tekshiradi. Xaridor faqat o‘ziga tegishli buyurtma, taklif va fayllarni ko‘radi. Mijoz havolasidagi identifikatorning o‘zi ruxsat bermaydi.

- So‘rovdagi tashkilot, do‘kon, filial va obyekt bir-biriga mos kelmasa, tizim ma’lumot bermasdan rad etadi. Ruxsat bekor bo‘lsa, keyingi amalda tekshiruv qayta bajariladi.
- Mijoz telefoni, manzil, koordinata, chek va bot tokeni ommaviy havola hamda texnik logga yozilmaydi. Yopiq faylga kirish vakolat va muddat bilan chegaralanadi.
- Hisob o‘chirilganda shaxsiy ma’lumotlar amaldagi saqlash siyosatiga muvofiq o‘chiriladi yoki egasizlantiriladi. Zarur moliyaviy va audit yozuvlari tegishli majburiyat doirasida saqlanadi.
- Pul, qaytarish, xizmat ulash, xodim vakolati va savdo shartlarini o‘zgartirishda kim, qachon, qaysi do‘konda, nima sababdan amal bajargani tekshiriladigan bo‘lishi kerak.

<a id="s15"></a>

## 15. Mavjud kod bilan solishtirish

**Tekshiruv chegarasi.** 2026-yil 24-dekabrda v2.0 uchun [tezroq-app · 65dda4f](https://github.com/khafiy-labs/tezroq-app/commit/65dda4fc60481a6103df66ce9bf1819013d598d2) versiyasidagi quyidagi fayllar o‘qildi. Quyidagi kuzatuvlar shu versiyaga tegishli. v2.1 da hujjat talablari yangilandi, kod qayta tekshirilmadi. Serverdagi ishlash holati, haqiqiy to‘lov va yetkazish sinovi yoki to‘liq kod auditi bajarilgani haqida xulosa bermaydi.

| Tekshirilgan joy | Kuzatuv | Amalga oshirishda talab |
|---|---|---|
| [checkout.tsx](https://github.com/khafiy-labs/tezroq-app/blob/65dda4fc60481a6103df66ce9bf1819013d598d2/apps/storefront/checkout.tsx) | Yetkazish va olib ketish, hudud va manzil mantiqi bor | Har ikkala yo‘l ham do‘kon siyosatidan kelishi, faqat yetkazishda olib ketish yashirilishi kerak |
| [confirm.tsx](https://github.com/khafiy-labs/tezroq-app/blob/65dda4fc60481a6103df66ce9bf1819013d598d2/apps/storefront/confirm.tsx) | To‘lov usullari ro‘yxatidan `click` chiqarib tashlanmoqda | Jonli CLICK tayyor deb qabul qilinmaydi. Ko‘rinishni serverdagi faol ulanish va moslik bo‘yicha boshqarish kerak |
| [cart.yaml](https://github.com/khafiy-labs/tezroq-app/blob/65dda4fc60481a6103df66ce9bf1819013d598d2/contracts/openapi/cart.yaml) | `cash, transfer, click` qat’iy ro‘yxati va `delivery` mantiqiy qiymati mavjud | Yagona API da to‘lov taklifi va yetkazish varianti uchun barqaror ID qabul qilish |
| [transition.go](https://github.com/khafiy-labs/tezroq-app/blob/65dda4fc60481a6103df66ce9bf1819013d598d2/internal/commerce/cart/transition.go) | `transfer` yoki `click` uchun avans qiymati 0 bo‘lsa, tasdiqlashdan oldin jami talab qilinadi. Yakunlashda pul va topshirish tekshiriladi | Nol avansni avtomatik ravishda “olganda” deb talqin qilmaslik. Talab qilinadigan pul siyosat va tasdiqlangan sof tushumdan hisoblansin |
| [quote.go](https://github.com/khafiy-labs/tezroq-app/blob/65dda4fc60481a6103df66ce9bf1819013d598d2/internal/modules/quote/quote.go) | Qabul qilish buyurtma yaratadi. Tasdiqlashda taklif `converted` bo‘ladi. Individual ish uchun 7 kunlik texnik kutish va jami asosidagi foiz bor | Texnik kutishni 9-bo‘limdagi sozlamalarga o‘tkazish. Taklif uchun 3 kun, individual avans uchun 24 soat. Qat’iy avans, hisoblash bazasi, butun so‘mga yaxlitlash va rozilik tekshirilsin |
| [PR 139](https://github.com/khafiy-labs/tezroq-app/pull/139) va [PR 140](https://github.com/khafiy-labs/tezroq-app/pull/140) | Xarita hamda sotuvchi chati va bot xabarlari bo‘yicha o‘zgarishlar asosiy tarmoqqa qo‘shilgan | Xarita fayli, real Telegram yetkazilishi, do‘konlararo izolyatsiya va B20 integratsiyasini chiqariladigan versiyada qayta sinash |

### Yagona API shartnomasi

Loyiha hozircha amaldagi mijozlarsiz ishlab chiqilmoqda. Server, veb-panel, Mini App va API tavsifi bir xil shartnomaga birgalikda o‘tkaziladi. Alohida moslik qatlami yoki avvalgi do‘konlarni ko‘chirish ishlari rejalashtirilmaydi. Foydali mavjud modullar va sinovlar saqlanadi.

1. Javobda `payment_options[]` va `fulfillment_options[]` bo‘ladi. Har variantda `option_id`, tur, nom, narx, valyuta, zarur maydonlar va amal muddati qaytariladi. Ichki ulanish siri mijozga berilmaydi.
2. Xaridor `payment_option_id`, `fulfillment_option_id`, hisob versiyasi va zarur bo‘lsa tarif ID sini yuboradi. Server ularning ayni do‘kon, filial va savatga mosligini qayta tekshiradi.
3. Har bir tanlov xizmat nomi orqali taxmin qilinmasdan, tegishli do‘kon va ulanishga bog‘langan variant identifikatori bilan aniqlanadi. Tayyor bo‘lmagan yoki o‘chirilgan variant qabul qilinmaydi.
4. Eskirgan tarif va versiya uchun ziddiyat javobi, noto‘g‘ri maydon uchun tushunarli tekshiruv xabari, vakolatsiz obyekt uchun ma’lumot bermaydigan rad javobi qaytariladi.
5. Yangi xizmat qo‘shish uchun yangi qattiq kodlangan `if provider == ...` shartlari buyurtma yadrosiga kiritilmaydi. Provayderga xos qiymatlar integratsiya chegarasida tarjima qilinadi.

<a id="s16"></a>

## 16. Joriy etish tartibi va V1 chegarasi

**V1 chegarasi.** V1 P0–P7 bosqichlaridan iborat. CLICK va tashqi kuryer V1 uchun shart emas.

### Birinchi to‘liq savdo yo‘li

Pilotdagi birinchi do‘kon mavjud Telegram botini ulaydi, tayyor narxli mahsulotni qo‘shadi va olib ketish manzilini belgilaydi. Xaridor naqd to‘lovni tanlaydi. Sotuvchi buyurtmani tasdiqlaydi, tayyorlaydi va mahsulotni beradi. Pulni qabul qilish va mahsulotni berish alohida qayd etiladi. Ikkala shart bajarilganda buyurtma yakunlanadi. Ushbu yo‘lni muvaffaqiyatli sinash uchun avtomatik bot yaratish, onlayn to‘lov provayderi yoki tashqi kuryer shart emas.

| Navbat | Ish | Keyingi bosqichga o‘tish mezoni |
|---|---|---|
| P0 | Asosiy model va ruxsatlar | Egalik limiti, do‘konlararo ajratish, yagona API, pul va topshirish interfeyslari sinovga tayyor |
| P1 | Uch ekran, qoralama, panel va mavjud Telegram botini qo‘lda ulash | Egasi do‘konini tiklaydi, mahsulot va olib ketish nuqtasini qo‘shadi, yopiq Mini App ochiladi |
| P2 | Savat, narx, vaqtli bron, naqd buyurtma va bekor qilish | Savatning o‘zi zaxirani ushlamaydi. Tasdiqda buyurtma bilan bron birga yaratiladi. Parallel xarid va 24 soatlik chegara sinaladi |
| P3 | Birinchi to‘liq yo‘l, naqd kirim, olib ketish, chiqim, tarix va qaytarish | Bitta savdo boshidan oxirigacha ishlaydi. Takror bosish, pul olinmagan holat, bekor qilish, jismoniy qaytish va hisobot sinaladi |
| P4 | Bank o‘tkazmasi, dalil, qisman va ortiqcha tushum, qaytarish | Kassir haqiqiy kirimni bir marta yozadi. Tekshiruv, kechikkan pul, qoldiq va qaytarishlar solishtiriladi |
| P5 | Chat, so‘rov, taklif versiyalari, avans, kalendar va individual tayyorlash | Maslahat va taklif vakolatlari ajratilgan. To‘liq avanssiz ish boshlanmaydi. Takror tasdiq bitta buyurtma beradi |
| P6 | O‘z kuryeri, manzil, qaytish, kunlik ishlar va xabarlar | Kuryerga berishda bir chiqim, yetkazish vaqtida takroriy chiqim yo‘q. Qaytgan tovar tekshiriladi |
| P7 | Faol yo‘llar bo‘yicha pilot va bosqichma-bosqich ochish | Faol ssenariylar va do‘konlararo tekshiruvlar o‘tgan. Ochiq pul yoki zaxira xatosi yo‘q. Egasi tanlagan yo‘lni tasdiqlagan |

**P3 dan o‘tish mezoni.** Yopiq sinovda bitta mahsulotga ikkita parallel xarid kelganda bitta bron qoladi. Sotuvchi tasdiqlagach, muddat o‘tishi bronni yechmaydi. Olib ketishda bitta chiqim va bitta naqd kirim qayd etiladi. To‘lovsiz yakunlash rad etiladi. Bekor qilish va qaytarishdan keyin pul bilan qoldiq mos keladi. Natija tasdiqlanmaguncha quyidagi kengaytmalar ishga tushirilmaydi.

### Birinchi to‘liq yo‘ldan keyingi mustaqil kengaytmalar

| Imkoniyat | Eng erta boshlash | Ishga tushirish sharti |
|---|---|---|
| Telegram’da avtomatik bot yaratish | P3 dan keyin | Ega, bot va do‘kon bog‘lanishi, rad etish va qayta urinish sinovi. Qo‘lda ulash saqlanadi |
| CLICK yoki boshqa to‘lov provayderi | P3 va P4 dan keyin | Sinov hisobi, moslik, haqiqiy natijani tekshirish, takroriy xabar, uzilish va qaytarish sinovlari |
| Yandex orqali qo‘lda chaqirish yoki boshqa kuryer ulanishi | P3 va P6 dan keyin | Narx, hudud, bekor qilish, noma’lum natija va yagona chiqim tekshiriladi. To‘liq API alohida bosqich |
| Ko‘p do‘konli egalik | V1 dan keyin | Tarif limiti, ish joyini tanlash va B09 sinovi tasdiqlangan |

Kengaytmalar tayyor bo‘lguncha yopiq qoladi. Ular P7 da faqat o‘zi tanlagan yo‘l bilan savdo qiladigan do‘konni ushlab turmaydi. Yangi xizmatning qo‘shilishi faol buyurtmalardagi summa, ulanish va topshirish shartlarini o‘zgartirmaydi.

**V2 imkoniyatlari.** Mahsulot bo‘yicha alohida xarid yo‘li, aralash savatni kelishuvga yo‘naltirish yoki rozilik bilan ajratish, murakkab kalendar, to‘plam qismlari, obuna, xomashyo, raqamli topshirish, to‘liq kuryer API va yangi provayderlar. Har biri o‘z sinovidan keyin yoqiladi.

<a id="s17"></a>

## 17. Qabul sinovlari

Quyidagilar qabul mezonlari. Ularning bajarilganligi ushbu hujjat bilan tasdiqlanmaydi. Ikki alohida egaga bittadan do‘kon ochiladi. Bitta Telegram foydalanuvchisi ikkala do‘konda xaridor bo‘la oladi. Xodimlar, hisoblar, botlar va sinov ma’lumotlari do‘konlar kesimida ajratiladi.

**Sinovlarni tanlash.** P3 da birinchi savdo yo‘li va tegishli xavfsizlik holatlari tekshiriladi. Keyingi imkoniyatlar o‘z bosqichida tekshiriladi. Tashqi xizmatga oid bandlar xizmat yoqilguncha sinov muhitida bajariladi. B09 ko‘p do‘konli egalik ochilganda bajariladi. A24 va D01–D02 V1 da majburiy. Oldingi sinovlarning identifikatorlari saqlandi. Ro‘yxat 84 ta ssenariydan iborat. D guruhidagi 24 ta sinovning 22 tasi v2.1 da, D23 va D24 esa v2.2 da qo‘shildi.

### A · Savdo va ma’lumotlar yaxlitligi

| ID | Ssenariy | Kutilgan natija |
|---|---|---|
| A01 | Faqat yetkazish yoqilgan | Olib ketish ko‘rinmaydi. Uni majburan tanlagan so‘rov serverda rad etiladi |
| A02 | Faqat olib ketish yoqilgan | Xaridorning manzili, GPS, yetkazish haqi va kuryer tugmasisiz buyurtma beriladi |
| A03 | Bitta to‘lov vositasi mavjud | Usul avtomatik tanlanadi, summa va tegishli rekvizit ko‘rinadi |
| A04 | Shart va vosita mos kelmaydi | Qoralama saqlanadi, faollashtirish rad etiladi, oldingi sozlama ishlaydi |
| A05 | Chat so‘rovi ikki marta yuborildi | Bitta so‘rov to‘g‘ri suhbatga bog‘lanadi. Pul va zaxira o‘zgarmaydi |
| A06 | Taklif qabul qilingach javob yo‘qoldi | O‘sha buyurtma qaytadi. Ikkinchi bron yoki kirim yaratilmaydi |
| A07 | Taklif eskirdi yoki shart o‘zgardi | Eski versiya rad etiladi, yangisiga rozilik so‘raladi |
| A08 | Oxirgi variant uchun ikki xarid | Bir bron muvaffaqiyatli, ikkinchi xaridorga qolgan variantlar ko‘rsatiladi |
| A09 | To‘lov dalili takror yuklandi | Bitta urinish saqlanadi. Avtomatik tushum yaratilmaydi |
| A10 | Ikki xodim bir dalilni tasdiqladi | Bitta tasdiqlangan kirim va izchil tarix |
| A11 | Avans 30%, qoldiq uchun dalil rad etildi | Avans saqlanadi. Faqat qoldiq ko‘rsatiladi |
| A12 | Olganda to‘lanadigan mahsulot pulsiz topshirildi | Topshirish yoziladi. Pul tasdiqlanmaguncha buyurtma yakunlanmaydi |
| A13 | Pul tushgan buyurtma bekor qilindi | Bron va chiqim tekshiriladi, pul qaytarish majburiyati ochiladi |
| A14 | Takroriy xabar yoki pul qaytarishda javob uzildi | Ikkinchi kirim yoki qaytarish yo‘q. Asl operatsiya tekshiriladi |
| A15 | Mijoz GPS ruxsatini bermadi | Matnli manzil bilan davom etadi. Soxta koordinata uzatilmaydi |
| A16 | Xarita fayli yo‘q | Yo‘q fayl uchun 404 qaytadi. Matnli buyurtma ishlaydi |
| A17 | Xarita mavjud, manzil viloyatda | PMTiles sarlavhasi, HTTP 206, ko‘chalar, manba qaydi va tasdiqlangan nuqta tekshiriladi |
| A18 | Bir xil ismli ikki oluvchi | Telefon va nuqta aralashmaydi. Kontakt o‘zgarsa tasdiq yangilanadi |
| A19 | Kuryer almashtirildi | Eski yoki boshqa do‘kon kuryeri manzilni ko‘rmaydi |
| A20 | Yandex ochildi, chaqiruv tasdiqlanmadi | Buyurtma tayyor holatda qoladi, qayta ochish mumkin |
| A21 | Telegram xabarining natijasi noaniq | “O‘qildi” belgisi qo‘yilmaydi, boshqa do‘konga xabar ketmaydi |
| A22 | Hodisa takrorlandi yoki bot o‘chirildi | Yangi takroriy vazifa yo‘q, mavjud buyurtma panelda saqlanadi |
| A23 | Profil yoki tarif o‘zgardi | Eski buyurtma summasi, to‘lov va topshirish shartlari saqlanadi |
| A24 | Mijoz boshqa do‘kon taklifi, chati yoki faylini so‘radi | 403 yoki 404 qaytadi. Shaxsiy ma’lumot, dalil va koordinata berilmaydi |
| A25 | 360 va 390 piksel, kompyuter, o‘zbek va rus tillari | Matn kesilmaydi, ortiqcha maydon chiqmaydi, tugmalar ishlaydi |
| A26 | 10 ta so‘rov, 3 ta buyurtma, 2 ta to‘lov | Uch ko‘rsatkich alohida. Tushum tasdiqlangan kirimlarga mos |
| A27 | Bekor qilingan mahsulot omborga qaytmadi | Sotishga yaroqli miqdor avtomatik oshmaydi |
| A28 | Vakolatsiz to‘lov yoki qaytarish tasdig‘i | Server rad etadi, audit yoziladi, pul o‘zgarmaydi |
| A29 | CLICK yoki bot sozlanmagan | Tegishli amal berkitiladi. Tashqi xizmatga chaqiruv yuborilmaydi |
| A30 | Yakunlangan buyurtmadan so‘ng chat davom etdi | Buyurtma qayta ochilmaydi. Yangi so‘rov mumkin |

### B · Do‘kon ochish va boshqaruv

| ID | Tekshiriladigan natija |
|---|---|
| B01 | Telefonida jarayonni tark etgan sotuvchi kompyuterda o‘sha qoralamadan davom etadi. |
| B02 | Yo‘nalish o‘zgarsa qo‘lda tanlangan variantlar saqlanadi. Yangi shablon mavjud ma’lumotlarni bosib ketmaydi. |
| B03 | Qandolatchi faqat tayyor mahsulot sotsa, sana va avans majburiy bo‘lmaydi. |
| B04 | Narxi kelishiladigan mahsulot mustaqil savatda nol so‘mga sotilmaydi. |
| B05 | Faqat so‘rovlar ochilganda murojaat olinadi. Qabul qilinadigan tijorat taklifi yoki to‘lov talabi yuborilmaydi. |
| B06 | Ikki xaridor oxirgi variantni yoki boshqariladigan bitta bo‘sh vaqtni birgalikda tasdiqlay olmaydi. |
| B07 | Taklifni ikki marta bosish bitta buyurtma yaratadi. Chekni ikki marta yuborish ikkita tushum yaratmaydi. |
| B08 | Olib ketishda mijozning yetkazish manzili va GPS so‘ralmaydi. Narxi noma’lum kuryer bepul ko‘rinmaydi. |
| B09 | **V1 dan keyin.** Bir egaga tegishli ikki do‘kon o‘rtasida botni adashib bog‘lash, chat, ma’lumot yoki to‘lov ulanishini aralashtirish mumkin emas |
| B10 | Bot ulanishi bekor qilinsa qoralama qoladi. Avvalgi webhook tasdiqsiz almashtirilmaydi. |
| B11 | To‘lov usuli o‘chirilsa eski buyurtmalarni tekshirish va qaytarish mumkin. Yangi xaridor faqat faol usullarni ko‘radi. |
| B12 | Yopiq sinov jonli savdo statistikasini, pulni, zaxirani va yetkazish vazifalarini o‘zgartirmaydi. |
| B13 | 360 va 390 piksel kenglikda, klaviatura ochiq paytda ham xatoni tuzatish va davom etish mumkin. Tanlov va holatlar matnda ham ko‘rinadi. |

### C · Yangi xizmatlar va chegaraviy holatlar

| ID | Ssenariy | Kutilgan natija |
|---|---|---|
| C01 | Yangi to‘lov adapteri qo‘shildi | Asosiy buyurtma qoidalari va eski xizmatlar o‘zgarmaydi. Yangi xizmat faqat ulangan do‘konda chiqadi |
| C02 | Ikkinchi kuryer faqat bitta hududda ishlaydi | Hududdan tashqarida ro‘yxatdan olinadi, soxta tanlov serverda rad qilinadi |
| C03 | Bir provayderning ikki filial hisobi bor | Pul va qaytarish ayni filialning asl hisobiga bog‘lanadi |
| C04 | Yetkazish tarifi tasdiqdan oldin eskirdi | Yangi jami ko‘rsatiladi, roziliksiz pul olinmaydi |
| C05 | Onlayn to‘lov javobi yo‘qoldi | Asl operatsiya tekshiriladi. Ikkinchi xizmatdan avtomatik pul yechilmaydi |
| C06 | Kuryer chaqiruvining javobi kelmadi | Holat aniqlanmaguncha ikkinchi kuryer chaqirilmaydi |
| C07 | Muvaffaqiyatdan keyin kechikkan eski xabar keldi | Tasdiqlangan natija ortga qaytmaydi, kirim takrorlanmaydi |
| C08 | Eski xizmat yangi savdo uchun o‘chirildi | Yangi tanlovdan chiqariladi. Oldingi qaytarish va jo‘natma nazorati saqlanadi |
| C09 | 320 000 so‘mdan 70 000 so‘m qaytarildi | Sof tushum 250 000 so‘m. Qaytarilishi tasdiqlangan qism uchun yangi qarz yo‘q |
| C10 | Ikki kassir bitta qoldiqni parallel qaytarmoqchi | Jami qaytarish asl kirimning ruxsatli qismidan oshmaydi |
| C11 | Kuryer naqd pulni kassaga topshirdi | Xaridor kirimi ikki marta hisoblanmaydi |
| C13 | Test hisobidan haqiqiy do‘konga xabar keldi | Jonli buyurtma o‘zgarmaydi. Xato qayd etiladi |
| C14 | Yangi sozlama chiqarilib yana orqaga qaytarildi | Eski shartlar, real operatsiyalar, bronlar va ochiq majburiyatlar saqlanadi |
| C15 | Taklif qabul qilindi, avans hali kelmadi | Bitta kutilayotgan buyurtma mavjud. Avans talab qilinganda tayyorlash boshlanmaydi |
| C16 | Bitta savatda avval savol berildi, keyin xarid qilindi | Yozishma saqlanadi. Bitta buyurtma va tegishli bitta bron mavjud |
| C17 | Qoldiqning bir qismi to‘landi va yangi dalil rad qilindi | Oldingi kirim saqlanadi. Faqat qolgan summa so‘raladi |
| C18 | Bir provayderda qisman qaytarish API si yo‘q | Vakolatli xodimga qo‘lda hal qilish vazifasi ochiladi. Tasdiqsiz “qaytarildi” yozilmaydi |

### D · v2.1 va v2.2 uchun yangi tekshiruvlar

| ID | Harakat | Kutiladigan natija |
|---|---|---|
| D01 | Bitta ega ikki qurilmada bir vaqtda yaratadi, so‘ng qoralamani davom ettiradi | Bitta do‘kon paydo bo‘ladi. Ikkinchi yaratish yangi tashkilot yoki vaqtincha yopish orqali ham limitni chetlab o‘tmaydi |
| D02 | Egasi boshqa do‘konga xodim sifatida kiradi | O‘z do‘koni saqlanadi, boshqa do‘konda faqat berilgan vakolat ishlaydi. Begona botni ulash rad etiladi |
| D03 | Boshqa do‘konning yoki o‘chirilgan xizmatning variant ID si yuborildi | Server tasdiqni rad etadi. Yangi pul, bron va chaqiruv yo‘q |
| D04 | Bitta qoldiq bilan ikki savat ochildi, ikkala mijoz tasdiqladi | Savat ochilganda bron nol. Faqat bitta buyurtma va bitta bron yaratiladi |
| D05 | Naqd buyurtma 24 soat kutdi. Ikkinchisi muddatdan oldin tasdiqlandi | Birinchi tasdiqlanmagan pulsiz buyurtma bekor bo‘ladi. Ikkinchisining broni saqlanadi. Takroriy tekshiruv qoldiqni oshirmaydi |
| D06 | Oddiy o‘tkazma uchun 15 daqiqa o‘tdi, pul, dalil va noaniq operatsiya yo‘q | Talab yopiladi, buyurtma bekor qilinadi, bron faqat bir marta yechiladi |
| D07 | 14-daqiqada dalil yuborildi. Tekshiruv 24 soatdan oshdi | 15-daqiqada bron yechilmaydi. Dalil qabul qilinganidan 24 soat o‘tib mas’ulga vazifa chiqadi. Takroriy dalil vaqtni yangilamaydi |
| D08 | Taklif yuborilganiga 72 soat bo‘ldi | Qabul qilinmagan taklif eskiradi. Muddatdan oldin qabul qilingan versiyaning buyurtmasi o‘zgarmaydi |
| D09 | Individual avans o‘tkazma bilan to‘lanadi | 15 daqiqada yopilmaydi. 24 soatda hech qanday tushum, dalil yoki noaniq urinish bo‘lmasa vaqtli resurs bo‘shaydi |
| D10 | Tayyor buyurtma 48 soat olib ketilmadi | Eslatma va vazifa yaratiladi. Tasdiqlangan bron saqlanadi. Keyinroq kelishilgan vaqt bo‘lsa 48 soat shu vaqtdan boshlanadi |
| D11 | Sotuvchi umumiy muddatni o‘zgartirdi va bitta faol buyurtmani alohida uzaytirdi | Yangi qoida yangi yozuvlarga qo‘llanadi. Uzaytirilgan buyurtma bo‘yicha eski taymer bekor qilmaydi. Sabab auditda bor |
| D12 | Kuryer chaqirildi, mahsulot unga berildi, keyin mijozga yetdi | Chaqirishda chiqim yo‘q. Kuryerga berishda bitta chiqim. Mijozga topshirish va xabar takrorida boshqa chiqim yo‘q |
| D13 | Olib ketishda topshirish ikki marta bosildi. Boshqa jo‘natma yetkazilmay qaytdi | Mijozga berilgan tovar bir marta chiqadi. Qaytayotgan tovar faqat ombor qabul qilgach va yaroqliligi tekshirilgach sotuvga qaytadi |
| D14 | “Ikkala usul” chatidan taklif yaratish, yuborish va qabul qilish so‘raldi | Uchala amal serverda rad etiladi. Savol-javob va savat ishlaydi. “Avval kelishish”da tayyor do‘kon taklif yubora oladi |
| D15 | 100 001 va 100 005 so‘mdan 30% avans hisoblandi | Mos ravishda 30 000 va 30 002 so‘m. Avans va qoldiq yig‘indisi har safar jamiga teng |
| D16 | 96 000 so‘mlik avans uchun 90 000 so‘m tushdi, muddat tugadi, keyin 6 000 so‘m tushdi | Avval faqat 6 000 so‘m talab qilinadi. Bron va 90 000 so‘m saqlanadi. Ikkinchi kirimdan keyin sotuvchi tasdiqlashi mumkin |
| D17 | 320 000 so‘m jamida avans 96 000 so‘m. Alohida sinovlarda 100 000 yoki 325 000 so‘m tushdi | Birinchi holatda qoldiq 220 000. Ikkinchisida 5 000 so‘m qaytarish ochiladi, pul ikki marta hisoblanmaydi |
| D18 | Besh dona tovardan bittasi qaytarildi, natija takror yuborildi | Faqat qaytgan bitta dona va unga tegishli summa hisoblanadi. Qolgan to‘rtta savdoda saqlanadi |
| D19 | Bron bo‘shagach pul keldi va oxirgi tovar boshqa buyurtmaga ajratilgan | Haqiqiy tushum yoziladi. Yopilgan buyurtma tiklanmaydi, boshqa bron olinmaydi. Mas’ulga muqobil yoki qaytarish vazifasi chiqadi |
| D20 | Mavjud bot, tayyor mahsulot, naqd va olib ketish bilan yopiq sinov o‘tkazildi | Avtomatik bot va tashqi provaydersiz to‘liq savdo, bitta chiqim va bitta kirim bilan yakunlanadi |
| D21 | Savdo vaqtincha yopildi. Ochiq buyurtma va qabul qilinmagan taklif bor | Yangi buyurtma yoki so‘rov yaratilmaydi. Amaldagi buyurtma, tushum, topshirish va qaytarish davom etadi |
| D22 | P3 dan keyin yangi bot yaratish bekor qilindi yoki yangi xizmat sinovdan o‘tmadi | Qoralama va amaldagi ulanish saqlanadi. Yaroqsiz xizmat ko‘rinmaydi. Xizmat tekshirilgach egasi alohida yoqadi |
| D23 | Dalil rad etildi va tushum yo‘qligi aniqlandi. Asl muddat tugagan va 1 soatdan ko‘proq vaqt qolgan holatlarni alohida sinang | Rad etilgan paytdan boshlab bir marta 1 soat beriladi, bron saqlanadi. Asl muddatdan 1 soatdan ko‘proq vaqt qolgan bo‘lsa, o‘sha muddat amal qiladi. Keyingi imkoniyat faqat sotuvchining qayd etilgan qarori bilan beriladi. 1 soat sotuvchi sozlaydigan muddat emas |
| D24 | Individual ish taklifi qabul qilindi, to‘liq oldindan to‘lov talabi yaratildi. Boshlang‘ich muddatlarda bank o‘tkazmasi tanlandi | 15 daqiqada yopilmaydi. 24 soatlik muddat amal qiladi. 24 soatda tushum, tekshiruv va noaniq urinish bo‘lmasa, kutilayotgan buyurtma bekor qilinadi va vaqtli resurslar bo‘shaydi |

<a id="s18"></a>

## 18. Pilot va natijalarni o‘lchash

**Pilot.** Birinchi yopiq sinov tayyor mahsulot, naqd va olib ketish bilan o‘tkaziladi. Keyingi yo‘llar tayyor bo‘lgach kamida besh xil sotuvchida kuzatuv taklif etiladi. Ulardan biri ham tayyor, ham buyurtmaga mahsulot sotsin. Har biri telefonda yordamsiz birinchi namunasini yaratadi, sinov o‘tkazadi va bitta sozlamani o‘zgartiradi.

| Ko‘rsatkich | Hisoblash |
|---|---|
| Panelga yetib kelish | Panelga kirgan yangi do‘konlar / sozlashni boshlagan yangi do‘konlar |
| Birinchi foydali natijagacha vaqt | Boshlashdan birinchi haqiqiy mahsulot yoki so‘rov shakli saqlanguncha median va 90-persentil |
| Botda qayerda uzildi? | Ulashni boshlagan → Telegram’da tasdiqlagan → Mini App ochgan → muvaffaqiyatli sinagan. Yangi va eski bot alohida |
| 24 soatda ochilish | 24 soat ichida tegishli yo‘lni ochgan do‘konlar / kuzatuvga kamida 24 soat oldin kirgan yangi do‘konlar. So‘rov va buyurtma alohida |
| 7 kunda haqiqiy foydalanish | Birinchi real so‘rovga javob bergan yoki real buyurtma olgan do‘konlar / 7 kun kuzatilgan, tegishli yo‘lni ochgan do‘konlar. Ikki natija alohida |
| Moslashuv sifati | Birinchi haftada tavsiya qilingan modullarni o‘chirganlar, kerakli modulni topolmaganlar va yordam so‘ralgan bosqichlar |
| Muddatlarni moslash | Oltita muddat bo‘yicha haqiqiy kutish vaqti, kechikkan kirim, bron tugashi, tekshiruvdan o‘tmay qolgan dalil va qo‘lda uzaytirishlar alohida o‘lchanadi |

Hodisalar uchun do‘konning ichki identifikatori, tanlangan yo‘l, bosqich, vaqt va xato kodi kifoya. Telefon, manzil, token va chat matni analitikaga yozilmaydi. Takroriy bosishlar, demo hamda ichki sinovlar ajratiladi.

**Muddatlar bo‘yicha qaror.** Pilot yakunida har bir muddat bo‘yicha odatiy va uzoq kutish vaqtlarini solishtiramiz. Qaysi do‘konlarda qaysi muddat mijozni yo‘qotishga yoki zaxirani uzoq ushlab turishga olib kelganini alohida ko‘ramiz. Qiymat o‘zgarsa yangi versiya sifatida saqlanadi.

**Tekshiriladigan gipoteza.** Bir xil vazifalar bilan A guruhida beshta ekran ketma-ket, oxirgi ikkitasi ixtiyoriy. B guruhida uch ekran va paneldagi vazifalar. Asosiy mezon — 24 soatda tanlangan yo‘lni ishga tushirish. Qo‘shimcha mezonlar — yetti kunlik real foydalanish, noto‘g‘ri sozlangan usullar va yordam so‘rovlari. Yetarli trafik bo‘lmasa, kuzatuv natijalariga tayanamiz.

Har bir ishtirokchi kamida uchta sinov ishini yordamsiz bajara olishi kuzatiladi. So‘rovdan taklifga, taklifdan buyurtmaga o‘tish, savatni tark etish, dalilni tekshirish va bajarish vaqti ham alohida o‘lchanadi. Xizmatlar kesimida muvaffaqiyat, noaniq operatsiyalar, solishtirishga ketgan vaqt va takroriy urinishlar kuzatiladi. Kichik pilot statistik ustunlikni kafolatlamaydi.

<a id="s19"></a>

## 19. Qarorlar asoslari va ochiq tekshiruvlar

| Kuzatuv | Tijoratchi uchun qaror |
|---|---|
| [Qlay](https://qlay.uz/help/sozdat-magazin/) do‘kon nomi va havoladan birinchi mahsulotga o‘tadi. [Shaxsiy botni](https://qlay.uz/help/podklyuchit-svoego-bota/) alohida ulash mumkin. | Dastlabki natija sotuvchining o‘z mahsuloti tushgan vitrina bo‘lsin. V1 doirasida jonli savdo do‘konga bog‘langan botdan ishlaydi. |
| [QarzApp](https://qarzapp.uz/ru/blog/magazin-v-telegram) yo‘riqnomasida BotFather’dan token ko‘chiriladi. Qlay yangi botni tokensiz yaratish yo‘lini ham ko‘rsatadi. | Birinchi savdoda mavjud bot ulanadi. Avtomatik yaratish P3 dan keyin qo‘shiladi. |
| [WooCommerce](https://woocommerce.com/document/woocommerce-setup-wizard/) dastlabki savollar va ochilish vazifalarini ajratadi. [Shopify](https://help.shopify.com/en/manual/intro-to-shopify/initial-setup/setup-prepare-for-launch) ochishdan oldin sinov buyurtmasini tavsiya qiladi. | To‘lov va yetkazish talablarini panelga ko‘chiramiz. Sinov tanlangan savdo yo‘liga mos bo‘ladi. |
| [Shopify](https://help.shopify.com/en/manual/fulfillment/managing-orders/create-orders) qo‘lda tuzilgan buyurtma loyihasini mijozga yuborish imkonini beradi. [Square](https://squareup.com/help/us/en/article/6866-in-store-and-curbside-pickup-with-square-online-store) tayyorlash muddati va bir vaqtda olinadigan buyurtmalar sonini alohida hisobga oladi. | Individual ishda taklifni saqlaymiz. Xaridor xohlagan sana bilan sotuvchi kafolatlagan muddatni ajratamiz. |
| [GOV.UK](https://www.gov.uk/service-manual/design/form-structure) savollarni javobga qarab ko‘rsatishni, [W3C](https://www.w3.org/WAI/WCAG22/Understanding/redundant-entry.html) bir jarayonda ma’lumotni takror kiritishni kamaytirishni tavsiflaydi. | Telefon, ism va bot nomini qayta yozdirmaymiz. Ommaga chiqadigan qiymatlarni sotuvchi alohida tasdiqlaydi. |
| [Baymard](https://baymard.com/research-articles/checkout-flow-average-form-fields) xaridor buyurtmani rasmiylashtirayotganda ko‘rib chiqadigan maydonlar soni muhimligini ko‘rsatadi. | Sotuvchi uchun ham ortiqcha qarorlarni qisqartirishni sinaymiz. Tadqiqot sotuvchilar uchun aynan uch ekran eng yaxshi natija berishini isbotlamaydi. |

### Birinchi haqiqiy savdogacha

- [ ] Tijoratchining huquqiy roli, sotuvchi toifasi, oferta, fiskal hujjatlar va pul qabul qiluvchi hisob tekshirilgan.
- [ ] Har bir faol integratsiya uchun shartnoma, xizmat hududi, komissiya, amal chegaralari va qaytarish tartibi tasdiqlangan.
- [ ] Har bir do‘kon va filial bo‘yicha mas’ul shaxs, ish vaqti, bron, to‘lov va tekshiruv muddatlari sozlangan.
- [ ] Ishlab chiqarishga chiqariladigan versiyada mavjud ma’lumotlar, vakolatlar, kalitlar, qayta tiklash va sinov natijalari ko‘rib chiqilgan.
- [ ] Zaxira, tushum, qaytarish va maxfiylikka ta’sir qiluvchi ochiq xatolar bartaraf etilgan. Sotuvchi xaridor ko‘radigan yakuniy yo‘lni sinab, savdoni ochishni tasdiqlagan.

**Keyingi o‘zgarishlar.** Yangi savdo qoidasi qo‘shilganda tegishli bo‘lim, moslik jadvali, faol buyurtmalarga ta’siri va qabul sinovi bir tahrirda yangilanadi. Har bir xizmatga xos texnik ma’lumot alohida adapter hujjatida yuritilishi mumkin. Savdo bo‘yicha umumiy qarorlar shu hujjatda saqlanadi.
