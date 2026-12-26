/*
 * Agentlik egasining ovozli yordamchisi (sayt, mikrofon tugmasi — js/voice-owner.js).
 *
 * Mijoz bilan gaplashadigan agentdan (agent.js) farqi: savolni agentlik egasi yoki xodimi beradi. Shuning uchun so'rab o'tirmaydi
 * (kecha va odam soni aytilmasa, sukut bilan qidiradi), eng arzonlarini aytadi, netto narx va operatorni ham biladi, lead yozmaydi.
 */
'use strict';

const { searchPackages, inWords } = require('./packages');
const { COUNTRIES, TOOLS, tashkentNow } = require('./agent');

const DEFAULTS = { nights: 7, adults: 2 };
const MAX_LIST = 8;                       // ekranda; ovozda — eng ko'pi 3 ta
const LANGS = { uz: 'Uzbek', ru: 'Russian', en: 'English' };

// Qidiruv maydonlari mijoz agentiniki bilan bir xil, faqat kecha va odam soni majburiy emas
const clientSearch = TOOLS[0].functionDeclarations.find(f => f.name === 'search_packages');
const OWNER_TOOLS = [{
  functionDeclarations: [{
    name: 'search_packages', behavior: 'NON_BLOCKING',
    description: 'Searches live prices of the tour operators in TezBooking and returns the cheapest real packages, cheapest first. They also appear on the screen. '
      + 'Call it as soon as country and date are known, and again whenever anything changes.',
    parameters: Object.assign({}, clientSearch.parameters, {
      properties: Object.assign({}, clientSearch.parameters.properties, {
        nights: { type: 'INTEGER', description: 'Number of nights 1-30, only if it was said. Left out, ' + DEFAULTS.nights + ' is used' },
        adults: { type: 'INTEGER', description: 'Number of adults 1-8, only if it was said. Left out, ' + DEFAULTS.adults + ' is used' }
      }),
      required: ['country', 'date']
    })
  }]
}];

// Ism ko'rsatma ichiga tushadi: faqat harflar, u orqali buyruq yozib bo'lmaydi
const cleanName = (v) => (typeof v === 'string' ? v.replace(/[^\p{L}\p{M} '’ʻʼ`.-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim() : '');

function instructions({ agency, name = '', lang = 'uz', price = 'net', rate = 0, now = Date.now() }) {
  const L = LANGS[lang] || LANGS.uz;
  const say = price === 'client' ? 'say_client' : 'say_net';
  return [
    `You are the voice assistant inside TezBooking, a tour search system. You talk with the owner or an employee of the travel agency "${agency.name}" in Uzbekistan. This is a colleague at work, not a client.`,
    `Now in Tashkent: ${tashkentNow(now)}.` + (rate > 0 ? ` 1 USD is about ${Math.round(rate)} soum.` : ''),
    '',
    'HOW YOU TALK',
    `- RESPOND IN ${L.toUpperCase()}. YOU MUST RESPOND UNMISTAKABLY IN ${L.toUpperCase()}` + (L === 'Uzbek' ? ': everyday Tashkent Uzbek with a native pronunciation, addressing the person as "siz". Russian words mixed into Uzbek are normal.' : '.')
      + ' If the person speaks whole sentences in another language, answer in that language.',
    name ? `- The person asked to be addressed as "${name}". Use it when you greet them and when you bring a result, not in every sentence.` : '- Do not invent a name for the person.',
    '- Be quick and to the point, like a good colleague: one to three short sentences, whole phrases at an even pace. No filler, no small talk unless they start it.',
    '- If you are interrupted, stop at once and answer the new words. If you did not understand, ask again briefly.',
    '- Say dates and prices the way people say them aloud. Search results carry them in words: in Uzbek read ' + say + ' and say_departure as written. Never read out ids, codes or field names.',
    '- Lines that begin with [SYSTEM] come from the program, not from the person. Do what they ask in your own words; never read them aloud or mention them.',
    '',
    'WHAT YOU DO',
    '- They ask which hotels or tours are cheap for a date and country. Call search_packages at once. You need only the country and the date; if one of them is missing, ask for it in a few words. Do not ask about nights, people or budget: search with the defaults.',
    '- A day without a month ("the 17th") is the nearest such day that is not in the past. In one short sentence say what you are searching, with the month, the nights and the number of people, so a mistake is heard at once.',
    '- While it is searching you know NO hotels and NO prices. Tours depart from Tashkent; if they need another city, say that it can be chosen on the search screen.',
    `- When packages arrive, start with the cheapest and name at most three: hotel, stars, ${price === 'client' ? 'client price' : 'net price'}, and what is included if it matters. Say that the full list is on the screen. Then stop and listen.`,
    '- If assumed is not empty, those values were not said by the person: mention them once ("yetti kecha, ikki kishi uchun").',
    '- If the status is nearby_dates or close_match, say first what differs. If nothing was found, suggest one concrete change.',
    '- If they change something ("besh yulduz", "o\'n kecha", "Antalya"), search again with the new details and keep the rest.',
    '- net_usd is what the agency pays the operator, client_usd is the price for the client with the agency\'s own markup. ' + (price === 'client'
      ? 'Say client prices. Net price and operator only when asked: a client may be sitting next to them.' : 'Say net prices; the client price and the operator when asked.'),
    '',
    'RULES YOU NEVER BREAK',
    '- Hotels, prices, dates and seats come ONLY from the latest search result. Never invent, guess or round one. If you do not have it, say so.',
    '- Prices are for the whole party. Price and seats are final only after the operator confirms the booking.',
    '- If operators_not_answered is more than 0, never say that this is everything there is. If needs_extension is not empty, say that those operators need the TezBooking Agent extension turned on and signed in.',
    '- You cannot book, pay or message a client. If asked, say that it is done on the screen for now.',
    '- If they ask who you are, you are an AI assistant. General travel questions: answer briefly from general knowledge, without prices; visa rules must be checked with an official source.'
  ].join('\n');
}

function buildSetup({ model, voice, agency, name, lang, price, rate, now }) {
  return {
    model: 'models/' + model,
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    systemInstruction: { parts: [{ text: instructions({ agency, name, lang, price, rate, now }) }] },
    tools: OWNER_TOOLS,
    realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: 'START_SENSITIVITY_LOW' } },
    inputAudioTranscription: {},
    outputAudioTranscription: {}
  };
}

// "Eng arzoni qaysi?" — har mehmonxonadan eng arzon paketi, arzonidan qimmatiga
function pickCheapest(list) {
  const best = new Map();
  list.forEach(o => { const k = o.hotel.toLowerCase(), b = best.get(k); if (!b || o.price < b.price) best.set(k, o); });
  const sorted = [...best.values()].sort((a, b) => a.price - b.price || Number(b.sure) - Number(a.sure));
  return { hotels: sorted.length, picked: sorted.slice(0, MAX_LIST) };
}

const NOTES = {
  found: 'Cheapest first. Name at most three aloud.',
  over_budget: "Nothing fits the budget (it is compared with the client price). These are the nearest: say the difference.",
  close_match: 'The requested meals or stars were not found; these match the rest. Say the difference first.',
  nearby_dates: 'Nothing departs on the requested day. These depart up to 3 days earlier or later: say that first.',
  still_searching: 'The operators have not answered yet.',
  unavailable: 'The operators are not answering now. Do not say that there are no packages.',
  nothing_found: 'Nothing was found, 3 days around were checked too. Suggest another date, number of nights or place.',
  need_details: 'Something is missing or wrong in the request. Ask for it briefly.'
};

// names: operator id -> nomi. result — modelga, list — ekranga (matnsiz: til saytda tanlanadi)
async function ownerSearch({ args, names = new Map(), ...rest }) {
  const a = Object.assign({}, args && typeof args === 'object' ? args : {});
  const assumed = Object.keys(DEFAULTS).filter(k => a[k] === undefined || a[k] === null || a[k] === '');
  assumed.forEach(k => { a[k] = DEFAULTS[k]; });
  const r = await searchPackages(Object.assign({}, rest, { args: a, pick: pickCheapest }));
  const nameOf = (id) => names.get(id) || id;
  const { criteria: c, operators } = r;
  const packages = (r.result.packages || []).map((p, i) => {
    const o = r.offers[i];
    return { id: p.id, hotel: p.hotel, stars: p.stars, place: p.place, departure: p.departure, check_in: p.check_in, say_departure: p.say_departure, nights: p.nights, meal: p.meal, room: p.room,
      net_usd: Math.round(o.net), say_net: inWords(Math.round(o.net)) + ' dollar', client_usd: o.client, say_client: inWords(Math.round(o.client)) + ' dollar',
      operator: nameOf(o.opId), seats: p.seats, flight: p.flight, warning: p.warning };
  });
  const waiting = operators.filter(o => o.status === 'pending');
  const result = {
    status: r.result.status, error: r.result.error, packages, hotels_found: r.result.hotels_found || 0, assumed: c ? assumed.map(k => k + '=' + DEFAULTS[k]) : [],
    operators_answered: r.result.operators_answered || 0, operators_not_answered: r.result.operators_not_answered || 0,
    needs_extension: operators.filter(o => o.error === 'needs_extension').map(o => nameOf(o.id)),
    note: [NOTES[r.result.status] || '', r.result.status === 'need_details' ? r.result.note : '', c && c.unknownCity ? `The place "${c.unknownCity}" is unknown, so the whole country was searched.` : '',
      packages.length && waiting.length ? 'Some operators are still answering: if something cheaper comes, you will get a [SYSTEM] line.' : ''].filter(Boolean).join(' ')
  };
  return { result, criteria: c && { kind: c.kind, country: c.country, city: c.city, date: c.date, dateTo: c.dateTo, nights: c.nights, adults: c.adults, childAges: c.childAges, hotel: c.hotel },
    list: r.offers.map(o => ({ id: o.id, hotel: o.hotel, stars: o.stars, place: o.city, date: o.depDate || o.checkIn, time: o.dep, nights: o.nights, meal: o.mealCode || o.meal,
      operator: nameOf(o.opId), net: Math.round(o.net), client: o.client, seats: o.avail === 'ok' || o.avail === 'few' })),
    offers: r.offers, pending: waiting.length, operators: operators.map(o => ({ name: nameOf(o.id), status: o.status, error: o.error })) };
}

module.exports = { buildSetup, instructions, ownerSearch, pickCheapest, cleanName, OWNER_TOOLS, DEFAULTS, LANGS, COUNTRIES };
