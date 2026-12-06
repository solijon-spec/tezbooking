'use strict';

/*
 * Fon ishlari belgisi: rejali yig'ish (prefetch), faol qidiruvlarni fonda yangilash va "eskirgan natija berildi — yangisi fonda".
 * Bularni hech kim kutmaydi, shuning uchun operatorga so'rov limitining faqat bir qismini oladi, tunda (tinch soatlarda)
 * umuman yuborilmaydi va so'rovlar orasida uzunroq tanaffus qiladi (server/live/budget.js).
 * Belgi so'rovlar zanjiri bo'ylab o'zi uzatiladi (AsyncLocalStorage): runBackground(() => ...) ichidagi barcha so'rovlar — fon.
 */

const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const runBackground = (fn) => als.run({ background: true }, fn);
const isBackground = () => { const s = als.getStore(); return !!(s && s.background); };

module.exports = { runBackground, isBackground };
