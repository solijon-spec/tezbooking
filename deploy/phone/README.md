# AI telefon: arizadagi mijozga qo'ng'iroq

Firma panelidagi **Arizalar** bo'limida "AI qo'ng'iroq qilsin" bosiladi → `server/voice/phone.js` Asterisk'ga raqamni terdiradi → mijoz go'shakni ko'targach
ovoz AudioSocket orqali shu serverga, undan Gemini Live'ga boradi → tanlangan paket, ism va xulosa arizaga yoziladi. AVA kerak emas (u o'rnatilgan bo'lsa, ishlayveradi).

| Fayl | Vazifasi |
|---|---|
| `TELEFON-SINOV.bat`, `sinov.sh` | Windows kompyuterda sinash (WSL Ubuntu ichida sayt + Asterisk) |
| `asterisk.sh` | Asterisk'ni tayyorlaydi: kompyuterda ham, serverda ham |
| `pjsip.conf` | Sinov telefoni (1001) |
| `raqam.sh`, `RAQAM-ULASH.bat` | Haqiqiy SIP raqamni ulash: server, login, parol va raqamni so'raydi, ulanganini tekshiradi. `uzish` bilan uziladi |
| `COPILOT.md` | Serverga qo'yish uchun Copilot'ga prompt |

## Kompyuterda sinash

1. `.env` da `GEMINI_API_KEY` bo'lsin. Boshqa oynada ishlab turgan `server/demo.js` ni to'xtating (3100-port bitta).
2. `TELEFON-SINOV.bat` ni oching. U MicroSIP uchun server, login va parolni ko'rsatadi.
3. http://localhost:3100/admin#leads (`demo` / `demo12345`) → ariza qo'shing → **AI qo'ng'iroq qilsin**. MicroSIP jiringlaydi.

MicroSIP'dan `600` — o'z ovozingiz qaytadi, `800` — AI bilan gaplashasiz (mijoz o'zi qo'ng'iroq qilgandek).

Sinov rejimida (`PHONE_TRUNK` bo'sh) arizadagi raqam terilmaydi, faqat 1001 jiringlaydi. SIP raqam `RAQAM-ULASH.bat` bilan ulangan bo'lsa, `TELEFON-SINOV.bat`
har safar "haqiqiy raqamlarga qo'ng'iroq qilinsinmi?" deb so'raydi; `ha` demasangiz, sinov.

## Serverda

1. `sudo bash deploy/phone/asterisk.sh` — Asterisk'ni o'rnatadi va parolini `/etc/tezbooking.env` ga qo'shadi. Keyin `systemctl restart tezbooking`.
2. `sudo bash deploy/phone/raqam.sh` — SIP raqamni ulaydi. **Shundan keyin qo'ng'iroqlar haqiqiy mijozlarga ketadi.**
3. Internetga faqat SIP (5060/udp) va RTP (10000–10200/udp) ochiladi, iloji bo'lsa faqat operator manzilidan. 8088 va 9092 faqat 127.0.0.1 da.

Mijoz SIP raqamga o'zi qo'ng'iroq qilsa, AI javob beradi. Raqami arizalarda bo'lsa — o'sha firma nomidan, bo'lmasa — `VOICE_AGENCY` firmasi nomidan.

Haqiqiy raqamga faqat 10:00–18:00 da (Toshkent) va firma "mijoz rozi" deb tasdiqlagandan keyin qo'ng'iroq qilinadi; tasdiq vaqti arizada saqlanadi.
"Qo'ng'iroq qilmang" degan mijozga boshqa terilmaydi. Bir vaqtda `PHONE_LINES` ta (sukut 1) qo'ng'iroq.
