# Ovozli AI agent

Mijoz bilan o'zbekcha (kerak bo'lsa ruscha) erkin gaplashadi, sana, davlat, odam soni va byudjetni bilib oladi, TezBooking'dan haqiqiy
paketlarni topib taklif qiladi va natijani menejer uchun yozib qo'yadi. Ssenariy yo'q: modelga maqsad va qoidalar beriladi (`agent.js`).

| Fayl | Vazifasi |
|---|---|
| `agent.js` | Agentning ko'rsatmasi, funksiyalari (`search_packages`, `save_lead`, `end_call`), modellar va ovozlar; telefon uchun varianti ham shu yerda |
| `packages.js` | Jonli qidiruv -> mijozga aytiladigan 4 tagacha variant (faqat mijoz narxi; netto va operator agentga berilmaydi) |
| `owner.js` | Agentlik egasining yordamchisi: ko'rsatma, qidiruv funksiyasi, eng arzon paketlar (netto, mijoz narxi, operator) |
| `index.js` | API: bir martalik kalit, qidiruv, lead, arizalar |
| `instagram.js` | Instagram Direct xabarlari → ariza |
| `phone.js` | Telefon ko'prigi: Asterisk ↔ Gemini |
| `../../js/voice-live.js` | Gemini Live protokoli — brauzerda ham, Node'da ham ishlaydi |
| `../../js/voice-audio.js` | Mikrofon va karnay — ikkala sahifa uchun umumiy |
| `../../js/voice-owner.js` | Saytdagi mikrofon tugmasi va oynasi |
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

## Agentlik egasining mikrofoni

Kirgan firma saytda "Ovoz bilan so'rash" tugmasini bosadi va so'raydi: "17-yanvarga Turkiyada qaysi mehmonxonalar arzon?" Yordamchi firmaning o'z operatorlaridan
(kengaytma orqali ulanganlari ham) qidiradi, eng arzon 3 tasini aytadi, 8 tagacha paketni ekranga chiqaradi. Kecha va odam soni aytilmasa — 7 kecha, 2 katta, buni
aytib o'tadi. Uchish doim Toshkentdan. Bron qilmaydi. Sayt "Mijoz narxi" holatida bo'lsa, faqat mijoz narxi ko'rinadi va aytiladi.

- API: `/api/agency/voice/{config,session,search,end}` — firma sessiyasi bilan, tarifi faol bo'lsa. Kalit brauzerga berilmaydi, faqat bir martalik kalit.
- `GEMINI_API_KEY` bo'lmasa tugma ko'rinmaydi. Har firmaga kuniga `VOICE_OWNER_DAILY_CALLS` (sukut 40) suhbat.
- 45 soniya jimlikdan keyin mikrofon o'zi o'chadi.
- Kompyuterda sinash: `.env` ga `GEMINI_API_KEY` yozing, `npm run demo`, http://localhost:3100 (`demo` / `demo12345`). Mikrofon faqat `localhost` yoki HTTPS'da ishlaydi.

## Arizalar va AI qo'ng'iroq

Firma o'z Telegram akkauntiga TezBooking botini ulaydi (Sozlamalar → Chat Automation; botda @BotFather → Bot Settings → Business Mode yoqilgan bo'lsin). Mijoz yozgan tur
so'rovi firma panelidagi **Arizalar**ga tushadi, boshqa yozishmalar saqlanmaydi. Raqam yozilmagan bo'lsa va firma javob yozishga ruxsat bergan bo'lsa, bot bir marta raqam
so'raydi.

Instagram (`instagram.js`): firma professional akkauntining kalitini **Arizalar → Instagram** ga qo'yadi (Meta ilovasi → Instagram → API setup with Instagram business login →
Generate token). Kalit shifrlanib saqlanadi va haftada bir o'zi yangilanadi. Yangi xabarlar har 30 soniyada o'qiladi, ulanishdan oldingilari olinmaydi. O'zingiz boshqaradigan
akkauntlar uchun Standard Access yetadi; boshqa firmalar o'zi ulashi uchun Meta App Review (Advanced Access) kerak.

Shu ro'yxatdan AI mijozga qo'ng'iroq qiladi: `phone.js`, o'rnatish — [`deploy/phone/README.md`](../../deploy/phone/README.md).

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
