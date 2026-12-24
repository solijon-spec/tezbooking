# Ovozli AI agent

Mijoz bilan o'zbekcha (kerak bo'lsa ruscha) erkin gaplashadi, sana, davlat, odam soni va byudjetni bilib oladi, TezBooking'dan haqiqiy
paketlarni topib taklif qiladi va natijani menejer uchun yozib qo'yadi. Ssenariy yo'q: modelga maqsad va qoidalar beriladi (`agent.js`).

| Fayl | Vazifasi |
|---|---|
| `agent.js` | Agentning ko'rsatmasi, funksiyalari (`search_packages`, `save_lead`, `end_call`), modellar va ovozlar; telefon uchun varianti ham shu yerda |
| `packages.js` | Jonli qidiruv -> mijozga aytiladigan 4 tagacha variant (faqat mijoz narxi; netto va operator agentga berilmaydi) |
| `index.js` | API: bir martalik kalit, qidiruv, lead |
| `../../js/voice-live.js` | Gemini Live protokoli — brauzerda ham, Node'da ham ishlaydi |
| `../../js/voice-out.js` | Agent ovozini uzluksiz chiqarish: kech kelgan bo'laklar uchun zaxira, uzilishlar hisobi |
| `../../voice.html`, `js/voice.js` | Telefonsiz sinov sahifasi: `/voice` |

## Ishga tushirish

1. https://aistudio.google.com/apikey dan kalit oling.
2. Serverda (root) o'zingiz ishga tushiring — kalit ekranda va buyruqlar tarixida ko'rinmaydi:
   ```bash
   read -rsp 'Gemini kaliti: ' K; echo
   sed -i -e '/^GEMINI_API_KEY=/d' -e '$a\' /etc/tezbooking.env && printf 'GEMINI_API_KEY=%s\n' "$K" >> /etc/tezbooking.env; unset K
   systemctl restart tezbooking
   ```
3. Owner panelga kiring va `https://<domen>/voice` ni oching.

Nginx'ni o'zgartirish shart emas: ovoz brauzerdan Google'ga to'g'ridan-to'g'ri ketadi, sahifa API'si esa ochiq turgan `/api/admin/` ichida.
Bepul kalitda suhbatlar Google'ga o'z mahsulotini yaxshilash uchun boradi — haqiqiy mijozlardan oldin AI Studio'da pullik tarifga o'ting.

Agent jim qolmaydi: qidiruv cho'zilsa yoki mijoz javob bermasa, sahifa unga ishora beradi (`js/voice-live.js`, `Silence`), uch ishoradan keyin xayrlashadi. Aynan
so'ralgan kunga paket bo'lmasa, 3 kungacha yaqin kunlar qaraladi. Xulosa yozilmay uzilgan suhbat ham lead bo'lib qoladi (`POST end`).

Suhbat tepasidagi qator uzilish sababini ko'rsatadi: "Internetdan ovoz kechikdi" — aloqa sekin; "Agentning gapi bo'lindi" — mijoz gapirgan
yoki mikrofon karnaydan agentning o'zini eshitgan (naushnik bilan solishtiring).

## Telefon ulash: AVA

Telefon qismi uchun tayyor ochiq dastur — AVA (Asterisk). Uning sozlamasi va o'rnatish yo'riqnomasi: [`deploy/ava/README.md`](../../deploy/ava/README.md).
AVA Gemini bilan o'zi gaplashadi, bu API'dan esa ko'rsatma (`call`), paket (`search`) va lead yozishni (`lead`) oladi, `VOICE_AGENT_TOKEN` bilan.

Bitta suhbat ko'pi bilan 10 daqiqa (Gemini ulanishi). Brauzerdagi sinov ham shu chegarada to'xtaydi.

## Lead qabul qilish (hali ulanmagan)

`POST /api/voice/lead` — `{ source: 'telegram' | 'instagram' | 'site' | 'phone', name, phone, contact, text }`. Matndan davlat, sana, kecha va
odam soni ajratiladi, `missing` da yetishmaganlari qaytadi. Navbat: `GET /api/voice/leads?status=new`.

- **Telegram:** hozirgi bot tur firmalarning xodimlari uchun, mijozlarga emas. Mijozlar uchun alohida bot yoki Telegram Business ulanishi kerak.
- **Instagram:** Instagram professional (Business) akkaunt va Meta ilovasi kerak: xabarlarni o'qish ruxsati va webhook.
- Qo'ng'iroq uchun telefon raqam shart: direct'da raqam bo'lmasa, avval xabarda so'raladi.
