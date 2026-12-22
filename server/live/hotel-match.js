'use strict';

/*
 * Mehmonxona nomi bo'yicha moslik (agent topshirig'idagi "CAMIA RESORT" -> operatordagi nom).
 * So'ralgan nomdagi har bir muhim so'z operatordagi nomda butun so'z sifatida bo'lishi kerak:
 *   "Camia Resort"  ~ "CAMIA RESORT & SPA", "Camia Phu Quoc"   ("resort", "hotel", "spa" — umumiy so'zlar, majburiy emas)
 *   "Rixos Belek"   ~ "Rixos Premium Belek"
 *   "Rixos Belek"   ≁ "Rixos The Palm Dubai"
 *   "Wyndham Grand Phu Quoc" ≁ "Wyndham Garden Grandworld Phu Quoc"   (2026-12-22: "grand" so'z boshi sifatida "grandworld"ga
 *   mos kelib, Asialuxe boshqa mehmonxona paketini berardi — endi so'z to'liq mos bo'lishi kerak)
 */

const GENERIC = new Set(['hotel', 'hotels', 'otel', 'отель', 'resort', 'resorts', 'spa', 'the', 'and', 'by']);

const words = (text) => String(text || '').toLowerCase().replace(/ё/g, 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);

// So'ralgan nomdan eski nom va izohni olib tashlash: "ORCHID HOTEL AL BARSHA EX. (GOLDEN TULIP AL BARSHA)" -> "ORCHID HOTEL AL BARSHA",
// "Concorde Deira (ex. Golden Tulip Deira)" -> "Concorde Deira", "Rixos Premium 5*" -> "Rixos Premium". Operatorlar eski nomni har xil yozadi.
function coreName(name) {
  const s = String(name || '')
    .replace(/\([^)]*\)/g, ' ')                                     // qavs ichidagi izoh
    .replace(/(^|[\s,.;-])(ex|former|formerly|бывш\p{L}*)([.\s-]).*$/iu, '$1')  // "ex. ..." — eski nom
    .replace(/\b\d\s*\*+|\*+/g, ' ');                               // yulduz
  return s.trim() ? s : String(name || '');
}

// Nomning muhim so'zlari (umumiy so'zlar — hotel, resort, spa — bo'lmasa; faqat ulardan iborat bo'lsa — hammasi)
function keyTokens(name) {
  const all = words(coreName(name)).filter(word => word.length >= 2 || /\d/.test(word));
  const key = all.filter(word => !GENERIC.has(word));
  return key.length ? key : all;
}

// name -> (hotelName) => boolean; nom bo'sh bo'lsa — null (filtr yo'q)
function hotelMatcher(name) {
  const tokens = keyTokens(name);
  if (!tokens.length) return null;
  return (hotel) => {
    const have = new Set(words(hotel));
    return tokens.every(token => have.has(token));
  };
}

// Aynan shu mehmonxona: muhim so'zlar to'plami bir xil ("Camia Resort" = "CAMIA RESORT & SPA", lekin ≠ "Camia Phu Quoc").
// hotelMatcher so'z boshi bo'yicha keng moslaydi: "Kaya Palazzo" -> "Kaya Palazzo Golf", "Kaya Palazzo Ruins" ham.
// 2026-12-13: agent mehmonxona nomi bilan qidirganda shu "qo'shni" mehmonxonalarning paketlari ham kelardi.
const tokenSet = (name) => [...new Set(keyTokens(name))].sort().join(' ');
function sameHotel(name) {
  const want = tokenSet(name);
  if (!want) return null;
  return (hotel) => tokenSet(hotel) === want;
}
// Mos kelganlar ichida aynan shu nomli mehmonxona bo'lsa — faqat u; bo'lmasa ro'yxat o'zgarmaydi
function preferSameHotel(list, name, nameOf = (x) => x) {
  const same = sameHotel(name);
  if (!same) return list;
  const exact = list.filter(x => same(nameOf(x)));
  return exact.length ? exact : list;
}

module.exports = { hotelMatcher, coreName, sameHotel, preferSameHotel };
