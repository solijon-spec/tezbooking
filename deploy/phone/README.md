# AI telefon: arizadagi mijozga qo'ng'iroq

Firma panelidagi **Arizalar** bo'limida "AI qo'ng'iroq qilsin" bosiladi → `server/voice/phone.js` Asterisk'ga raqamni terdiradi → mijoz go'shakni ko'targach
ovoz AudioSocket orqali shu serverga, undan Gemini Live'ga boradi → tanlangan paket, ism va xulosa arizaga yoziladi. AVA kerak emas (u o'rnatilgan bo'lsa, ishlayveradi).

| Fayl | Vazifasi |
|---|---|
| `TELEFON-SINOV.bat`, `sinov.sh` | Windows kompyuterda sinash (WSL Ubuntu ichida sayt + Asterisk) |
| `asterisk.sh` | Asterisk'ni tayyorlaydi: kompyuterda ham, serverda ham |
| `pjsip.conf` | Sinov telefoni (1001) |
| `pjsip_operator.conf.namuna` | Haqiqiy SIP raqam ulash namunasi |

## Kompyuterda sinash

1. `.env` da `GEMINI_API_KEY` bo'lsin. Boshqa oynada ishlab turgan `server/demo.js` ni to'xtating (3100-port bitta).
2. `TELEFON-SINOV.bat` ni oching. U MicroSIP uchun server, login va parolni ko'rsatadi.
3. http://localhost:3100/admin#leads (`demo` / `demo12345`) → ariza qo'shing → **AI qo'ng'iroq qilsin**. MicroSIP jiringlaydi.

Sinov rejimida (`PHONE_TRUNK` bo'sh) arizadagi raqam terilmaydi, faqat 1001 jiringlaydi.

## Serverda

1. `sudo bash deploy/phone/asterisk.sh`, so'ng `/etc/tezbooking-phone.env` dagi `PHONE_ARI_PASSWORD` ni sayt sozlamasiga (`/etc/tezbooking.env`) qo'shing.
2. SIP operator ma'lumotlarini `pjsip_operator.conf.namuna` bo'yicha `/etc/asterisk/pjsip_operator.conf` ga yozing, `PHONE_TRUNK=operator` qo'shing. **Shundan keyin qo'ng'iroqlar haqiqiy mijozlarga ketadi.**
3. Internetga faqat SIP (5060/udp) va RTP (10000–10200/udp) ochiladi, iloji bo'lsa faqat operator manzilidan. 8088 va 9092 faqat 127.0.0.1 da.

Haqiqiy raqamga faqat 10:00–18:00 da (Toshkent) va firma "mijoz rozi" deb tasdiqlagandan keyin qo'ng'iroq qilinadi; tasdiq vaqti arizada saqlanadi.
"Qo'ng'iroq qilmang" degan mijozga boshqa terilmaydi. Bir vaqtda `PHONE_LINES` ta (sukut 1) qo'ng'iroq.
