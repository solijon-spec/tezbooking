# Ovozli AI agent

Mijoz bilan o'zbekcha (kerak bo'lsa ruscha) erkin gaplashadi, sana, davlat, odam soni va byudjetni bilib oladi, TezBooking'dan haqiqiy
paketlarni topib taklif qiladi va natijani menejer uchun yozib qo'yadi. Ssenariy yo'q: modelga maqsad va qoidalar beriladi (`agent.js`).

| Fayl | Vazifasi |
|---|---|
| `agent.js` | Agentning ko'rsatmasi, funksiyalari (`search_packages`, `save_lead`, `end_call`), modellar va ovozlar |
| `packages.js` | Jonli qidiruv -> mijozga aytiladigan 4 tagacha variant (faqat mijoz narxi; netto va operator agentga berilmaydi) |
| `index.js` | API: bir martalik kalit, qidiruv, lead |
| `../../js/voice-live.js` | Gemini Live protokoli — brauzerda ham, Node'da ham ishlaydi |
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

## Telefon ulash (hali qilinmagan)

Kerak bo'ladi: SIM kartali GSM shlyuz yoki +998 SIP raqam; serverda SIP qabul qiladigan dastur (LiveKit SIP: `livekit-server`, `livekit-sip`,
Redis va ochiq UDP portlar); u bilan shu API orasida kichik ko'prik. Ko'prik shu serverda ishlaydi va `VOICE_AGENT_TOKEN` bilan
`http://127.0.0.1:3000/api/voice/` ga murojaat qiladi (nginx bu yo'lga tashqaridan POST'ni o'tkazmaydi). Gemini kaliti unga kerak emas.

```js
const { VoiceLive } = require('../../js/voice-live.js');
const post = (path, body) => fetch('http://127.0.0.1:3000/api/voice/' + path, { method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.VOICE_AGENT_TOKEN }, body: JSON.stringify(body) }).then(r => r.json());

async function talk(leadId, phone) {              // phone — SIP tomoni: 8 kHz PCM16 beradi, 24 kHz PCM16 oladi
  const s = await post('session', { leadId });    // { error: 'do_not_call' } — bu raqamga qo'ng'iroq qilinmaydi
  if (s.error) return s;
  const live = new VoiceLive({ url: s.url, setup: s.setup,
    onAudio: pcm => phone.play(pcm), onInterrupted: () => phone.clear(), onEndCall: () => phone.hangUpWhenPlayed(), onClose: () => phone.hangUp(),
    onTool: (name, args) => post(name === 'search_packages' ? 'search' : 'lead', { callId: s.callId, args }).then(r => r.result) });
  live.connect();
  phone.onAudio(pcm => live.sendAudio(pcm, 8000));
  phone.onHangUp(() => live.close());
}
```

Bitta suhbat ko'pi bilan 10 daqiqa. Uzunroq kerak bo'lsa, `sessionResumption` qo'shiladi.

## Lead qabul qilish (hali ulanmagan)

`POST /api/voice/lead` — `{ source: 'telegram' | 'instagram' | 'site' | 'phone', name, phone, contact, text }`. Matndan davlat, sana, kecha va
odam soni ajratiladi, `missing` da yetishmaganlari qaytadi. Navbat: `GET /api/voice/leads?status=new`.

- **Telegram:** hozirgi bot tur firmalarning xodimlari uchun, mijozlarga emas. Mijozlar uchun alohida bot yoki Telegram Business ulanishi kerak.
- **Instagram:** Instagram professional (Business) akkaunt va Meta ilovasi kerak: xabarlarni o'qish ruxsati va webhook.
- Qo'ng'iroq uchun telefon raqam shart: direct'da raqam bo'lmasa, avval xabarda so'raladi.
