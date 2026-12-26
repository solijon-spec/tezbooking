# Copilot uchun prompt: arizalar va AI telefonni serverga qo'yish

Quyidagini Copilot'ga bering. Avval Claude `feat/leads-phone` ni `phase3/owner-console-documents` ga birlashtirgan bo'lishi kerak.

---

TezBooking'ning yangi versiyasini serverga qo'y va AI telefonni o'rnat. Har qadam natijasini ko'rsat. Xato chiqsa to'xta va menga ayt, aylanib o'tma.
Kalit va parollarni so'rama, ekranga va logga chiqarma.

1. GitHub Actions → `deploy` → Run workflow, ref: `phase3/owner-console-documents`. Tugagach https://tezbooking.uz/api/health javobini va serverdagi kommitni ko'rsat.
2. Serverda tekshir (hech narsani o'zgartirma): `lsb_release -d`, `free -m`, `ls /etc/asterisk`, `docker ps`, `ufw status`, `ss -lntup | grep -E ':(5060|8088|9092) '`.
   Asterisk allaqachon bor bo'lsa yoki Ubuntu 24.04 bo'lmasa — to'xta va menga ayt.
3. `/etc/tezbooking.env` da qaysi qatorlar borligini faqat nomi bilan ko'rsat: `grep -oE '^(GEMINI_API_KEY|VOICE_AGENCY|TELEGRAM_BOT_TOKEN|PHONE_[A-Z_]+)=' /etc/tezbooking.env`.
   `GEMINI_API_KEY` yoki `VOICE_AGENCY` yo'q bo'lsa, ularni o'zim yozaman: tayyor deganimni kut.
4. `sudo bash /opt/tezbooking/deploy/phone/asterisk.sh` → "Asterisk tayyor" chiqsin. Keyin `sudo systemctl restart tezbooking` va
   `journalctl -u tezbooking -n 40 --no-pager | grep "AI telefon"` → "sinov" deb yozilgan bo'lsin.
5. Firewall: mavjud qoidalarga (SSH, 80, 443) tegma. SIP operator manzilini mendan so'ra va faqat o'sha manzildan `5060/udp` va `10000:10200/udp` ni och.
   8088 va 9092 tashqariga ochilmasin; tashqaridan yopiqligini tekshirib ko'rsat.
6. SIP raqamni O'ZIM ulayman: `sudo bash /opt/tezbooking/deploy/phone/raqam.sh`. Bu buyruqni sen yurgizma. Tugatganimdan keyin `asterisk -rx "pjsip show registrations"` da
   Registered chiqishini ko'rsat.
7. Hech qanday qo'ng'iroqni sen boshlama. Birinchi qo'ng'iroqni o'z raqamimga o'zim qilaman.

Orqaga qaytarish: telefonni o'chirish — `sudo bash /opt/tezbooking/deploy/phone/raqam.sh uzish`; saytni qaytarish — Actions → `deploy` → oldingi kommit.
