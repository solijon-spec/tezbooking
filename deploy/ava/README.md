# Telefon qismi: AVA

[AVA](https://github.com/hkjarral/AVA-AI-Voice-Agent-for-Asterisk) (ochiq kod, MIT) — Asterisk/FreePBX telefon stansiyasiga ulanadigan ovozli agent.
U qo'ng'iroqni qabul qiladi yoki teradi va Gemini bilan gaplashadi. TezBooking unga har qo'ng'iroqda ko'rsatma beradi, paket qidiradi va
leadni yozadi. Mahkamlangan versiya: **v8.0.3** (2026-12-21).

> Holati: TezBooking tomoni tayyor va sun'iy so'rovlar bilan sinalgan. AVA'ning o'zi, jonli ovoz va haqiqiy qo'ng'iroq hali sinalmagan.

```
mijoz telefoni ── operator (rasmiy SIP raqam) ── internet ── kompyuter (FreePBX + AVA) ──┬── Google Gemini (ovoz)
                                                                                         └── https://tezbooking.uz/api/voice (paket, lead)
```

## Qayerda ishlaydi

**O'zbekistondagi alohida kompyuterda**, Germaniyadagi TezBooking serverida emas:

- SIP raqam operatorga login va parol bilan ulanadi: kompyuter o'zi tashqariga chiqadi. Operator boshqacha talab qilmasa, routerda port ochilmaydi.
- Mahalliy operatorlar SIP'ni ko'pincha faqat O'zbekiston ichidan qabul qiladi, SIP portlarini esa doim botlar qidiradi.
- AVA'ga kamida 2 yadro va 4 GB xotira kerak. TezBooking serveriga bunday yuk qo'shilmaydi.

Kompyuter: x86_64 (Intel yoki AMD), kamida 2 yadro, 4 GB (yaxshisi 8 GB) xotira, 60 GB disk, kabel bilan internet, doim yoqilgan. Eski ofis
kompyuteri ham bo'ladi, lekin disk tozalanib Debian 12 o'rnatiladi.

## Tartib

Avval https://tezbooking.uz/voice da agent bilan brauzerda gaplashing: AVA'da ovoz ham, aql ham xuddi shu. O'zbekchasi yoqmasa, quyidagilar kerak emas.
Raqamni 4-qadamdan keyin oling: undan oldin AVA'ni telefondagi bepul SIP ilova bilan sinab bo'ladi.

### 1. TezBooking serveri

`VOICE_AGENT_TOKEN` ni o'zingiz qo'ying. Token ekranga chiqmaydi, faylda qoladi:

```bash
grep -q '^VOICE_AGENT_TOKEN=.' /etc/tezbooking.env || { sed -i -e '/^VOICE_AGENT_TOKEN=/d' -e '$a\' /etc/tezbooking.env; printf 'VOICE_AGENT_TOKEN=%s\n' "$(openssl rand -hex 32)" >> /etc/tezbooking.env; }
systemctl restart tezbooking
```

Nginx tashqaridan `/api/voice/` ga POST'ni o'tkazmaydi (403). HTTPS server blokiga, `location / {` dan oldin qo'shiladi:

```nginx
location ^~ /api/voice/ {
    # allow <ofisning doimiy IP manzili>;   # IP doimiy bo'lsa shu ikki qatorni oching
    # deny all;
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Yo'l token bilan himoyalangan: tokensiz so'rov 401 oladi, `/api/admin/` ga tegilmaydi. Keyin `nginx -t && systemctl reload nginx`.

### 2. Kompyuter: FreePBX va AVA

1. Debian 12, ustiga [FreePBX 17](https://www.freepbx.org/freepbx17/). Asterisk 18 yoki yangisi kerak. ARI foydalanuvchisi yarating (o'qish va yozish, kuchli parol).
2. AVA:
   ```bash
   git clone --branch v8.0.3 https://github.com/hkjarral/AVA-AI-Voice-Agent-for-Asterisk.git ava && cd ava
   sudo ./preflight.sh --apply-fixes
   ```
3. Shu papkadagi `ai-agent.local.yaml` ni `config/ai-agent.local.yaml` qilib ko'chiring.
4. `.env` ga yozing (kalit va tokenni hech kimga yubormang; token `/etc/tezbooking.env` dagi bilan bir xil):
   ```
   GOOGLE_API_KEY=
   TEZBOOKING_URL=https://tezbooking.uz
   TEZBOOKING_VOICE_TOKEN=
   ASTERISK_ARI_USERNAME=
   ASTERISK_ARI_PASSWORD=
   TZ=Asia/Tashkent
   UVICORN_HOST=127.0.0.1
   ```
   `UVICORN_HOST=127.0.0.1` boshqaruv panelini (3003-port) faqat shu kompyuterda qoldiradi. Bu portni internetga ochmang: u kompyuterni to'liq boshqaradi.
5. `./install.sh --ui`, so'ng shu kompyuterda `http://127.0.0.1:3003`. Birinchi parol: `docker logs admin_ui | grep -i password`.
6. Sozlash ustasida **Google Live** ni tanlang, Asterisk ulanishini tekshiring va AI Engine'ni ishga tushiring.
7. **Agents** da `tezbooking` agenti bo'lishi kerak. Bo'lmasa, uni yarating: `prompt`, `greeting`, model va funksiyalar `ai-agent.local.yaml` ning `contexts` qismida.

### 3. Dialplan

`/etc/asterisk/extensions_custom.conf`:

```asterisk
[from-ai-agent]
exten => s,1,NoOp(TezBooking ovozli agenti)
 same => n,Set(AI_AGENT=tezbooking)
 same => n,Stasis(asterisk-ai-voice-agent)
 same => n,Hangup()
```

FreePBX: **Admin → Custom Destinations** ga `from-ai-agent,s,1`, uni bo'sh ichki raqamga (Misc Application) bog'lang, **Apply Config**.

### 4. Raqamsiz sinov

FreePBX'da ichki raqam oching, telefoningizdagi SIP ilovani (masalan, Linphone) shu Wi-Fi orqali ulang va agentning raqamini tering. Tekshiring:
o'zi salomlashadimi, gapini bo'lsa to'xtaydimi, qidiruvda 5 soniyadan uzoq jim qolmaydimi, xayrlashgach go'shakni qo'yadimi, lead `/voice` sahifasida chiqadimi.

### 5. Rasmiy SIP raqam

SIM shlyuz ishlatmang: Mobiuz ommaviy ofertasi raqamni GSM shlyuzda ishlatishni taqiqlaydi, Beeline va Uztelecom oldindan yozma rozilik so'raydi (2026-12-24).
Biznes uchun SIP raqam oling (masalan, Sarkor) va shartnomadan oldin so'rang: AI agent qo'ng'iroq qilishiga ruxsat bormi, bir vaqtda nechta liniya, mobil raqamlarga daqiqa narxi.

Raqam FreePBX'ga SIP trunk bo'lib ulanadi. Kiruvchi yo'nalish — `from-ai-agent,s,1`, chiquvchi yo'nalish — shu trunk. Avval faqat o'z raqamingizga qo'ng'iroq qilib ko'ring.

### 6. Leadlarga qo'ng'iroq qilish

1. `/voice` sahifasida **Qo'ng'iroq ro'yxatini yuklab olish (CSV)**. Unda faqat raqami bor, hali terilmagan va "qo'ng'iroq qilmang" demagan mijozlar.
2. AVA'da **Call Scheduling**: kampaniya oching (faqat 09:00–18:00, bir vaqtda 1 ta qo'ng'iroq), **Setup Guide** dagi dialplan'ni qo'shing, CSV'ni yuklang, **Start**.
3. Agent mijozni telefon raqamidan taniydi va xabarini biladi. Natija o'sha leadga yoziladi.

Faqat o'zi yozgan yoki raqam qoldirgan odamga qo'ng'iroq qiling va xabarini saqlang: PQ-265 bo'yicha 2026-yil 1-noyabrdan reklama qo'ng'iroqlari 18:00 dan
09:00 gacha taqiqlangan, 2027-yil 17-martdan mobil reklama uchun yozma yoki elektron rozilik kerak.

Hozircha ro'yxat qo'lda ko'chiriladi. AVA'ning terish bo'limi yangi va v8.0.3 da qayta sinalmagan: birinchi ro'yxat 2-3 ta o'z raqamingizdan bo'lsin.

## Qanday bog'langan

| AVA'dagi nomi | TezBooking | Kutish |
|---|---|---|
| `tezbooking_call` (gap boshlanishidan oldin) | `POST /api/voice/call`: ko'rsatma va birinchi salom | 4 s |
| `search_packages` (suhbat ichida) | `POST /api/voice/search` | 12 s, biz 5 s da javob beramiz |
| `save_lead` | `POST /api/voice/lead` | 8 s |
| `hangup_call` | AVA'ning o'zi | |
| `tezbooking_end` (qo'ng'iroq tugagach) | `POST /api/voice/end`: xulosa yozilmay uzilgan suhbat menejerga lead bo'lib qoladi | 5 s |

- **Qidiruv 5 soniyalik bo'laklarda.** AVA javob kelguncha agentni jim turg'izadi, qidiruv esa 15 soniyadan oshishi mumkin. Shuning uchun server 5 soniyada
  bori bilan javob beradi, agent mijoz bilan gaplashib turib qayta so'raydi. Operatorga ikkinchi so'rov ketmaydi.
- **Forma, JSON emas.** AVA'da mijoz aytmagan maydon JSON so'rovni butunlay to'xtatadi; formada esa `{city}` bo'lib keladi va server uni tashlab yuboradi.
- **Matnli ro'yxatlar.** AVA massiv turini Gemini'ga to'liq bermaydi, shuning uchun bolalar yoshi `5,9` ko'rinishida.
- Qidiruv javobi 8000 baytdan oshmasligi kerak, aks holda AVA uni modelga bermaydi (testda tekshiriladi).
- Ko'rsatma `server/voice/agent.js` da: o'zgartirilsa AVA'ga tegish shart emas. Funksiya maydoni o'zgarsa `ai-agent.local.yaml` ham yangilanadi (test eslatadi).
- TezBooking javob bermasa, agent uzr so'raydi, menejer qo'ng'iroq qilishini aytadi va xayrlashadi. Paket yoki narx o'ylab topmaydi.
