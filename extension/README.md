# TezBooking Agent (brauzer kengaytmasi)

Bu kengaytma qidiruv so'rovlarini **firmaning o'z kompyuteridagi brauzeridan**, firmaning **o'z login qilingan
operator sessiyasida** (o'z cookie, o'z IP) bajaradi. Server operatorga to'g'ridan-to'g'ri so'rov yubormaydi —
so'rov sizning brauzeringizdan ketadi.

## Nima qiladi va nima qilmaydi

- ✅ TezBooking'dan qidiruv kelganda, ochiq operator oynangizda **bitta** so'rov bajaradi va natijani qaytaradi.
- ✅ So'rov faqat **haqiqiy qidiruv** bo'lganda ketadi. Bo'sh paytda operatorlarga hech narsa yuborilmaydi.
- ✅ Faqat siz ulagan operator domenlariga so'rov yuboradi (boshqa saytga emas).
- ❌ CAPTCHA'ni **hech qachon o'zi yechmaydi** va aylanib o'tmaydi. Login yoki CAPTCHA kerak bo'lsa — sizdan
  o'z brauzeringizda qayta kirishingizni so'raydi (bildirishnoma + belgi). Buni **siz** yechasiz, dastur emas.
- ❌ Soxta IP, soxta "yangi foydalanuvchi" yoki yangi akkaunt ishlatmaydi.
- ❌ Operator parolini saqlamaydi va yubormaydi — brauzer allaqachon login qilingan.

## O'rnatish (bir marta)

1. Chrome'da `chrome://extensions` oching.
2. O'ng yuqorida **Developer mode** ni yoqing.
3. **Load unpacked** → shu `extension/` papkasini tanlang.
4. Kengaytma belgisini bosing (popup ochiladi).

## Ulash

1. TezBooking firma panelida **"Bu kompyuterni ulash"** tugmasini bosing — 6 xonali kod chiqadi.
2. Kengaytma popup'ida TezBooking manzili (masalan `https://tezbooking.uz`) va kodни kiriting → **Ulash**.
3. Operator oynalarini (kabinetlarini) **ochiq va login qilingan** holda qoldiring.

## Kundalik ishlash

- Operatorlarga odatdagidek o'zingiz kirib turasiz (login + kerak bo'lsa CAPTCHA).
- Qidiruv kelganda kengaytma o'sha ochiq sessiyada natijani oladi.
- Agar biror operatorda **"qayta kiring"** chiqsa — o'sha operatorni oching va qayta kiring. Shundan keyin ishlash davom etadi.

## Xavfsizlik eslatmasi

Kengaytma faqat TezBooking bergan, siz ulagan operator domenlariga so'rov yuboradi. Server boshqa saytga
yo'naltira olmaydi — kengaytma ro'yxatdan tashqari manzilni rad etadi.
