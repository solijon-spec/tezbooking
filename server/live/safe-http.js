'use strict';

const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const zlib = require('node:zlib');

// Siqilgan javob (gzip/deflate/br) — brauzerdagidek. Operator javoblari 5–10 barobar kichrayadi.
// 2026-12-10: Prestige/Selfie/Centrum (93.184.16x) va Malva serverdan (Contabo DE) birinchi ~16–27 KB dan keyin umuman paket
// yubormaydi (tcpdump: qayta yuborish ham yo'q) — siqilgan javob shu chegaraga sig'ishi mumkin. Bu himoyani chetlab o'tish
// emas: oddiy brauzer ham shu sarlavhani yuboradi.
const ACCEPT_ENCODING = 'gzip, deflate, br';
function decoderFor(encoding) {
  const e = String(encoding || '').trim().toLowerCase();
  if (e === 'gzip' || e === 'x-gzip') return zlib.createGunzip();
  if (e === 'deflate') return zlib.createInflate();
  if (e === 'br') return zlib.createBrotliDecompress();
  return null;
}

const blocked4 = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
].forEach(([address, prefix]) => blocked4.addSubnet(address, prefix, 'ipv4'));

const global6 = new net.BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const blocked6 = new net.BlockList();
[['2001::', 23], ['2001:db8::', 32], ['2002::', 16]].forEach(([address, prefix]) => blocked6.addSubnet(address, prefix, 'ipv6'));

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blocked4.check(address, 'ipv4');
  if (family === 6) {
    if (/^::ffff:/i.test(address)) return false;
    return global6.check(address, 'ipv6') && !blocked6.check(address, 'ipv6');
  }
  return false;
}

function validateUrl(value, allowedOrigin) {
  let url;
  try { url = value instanceof URL ? value : new URL(value); }
  catch (e) { throw Object.assign(new Error('invalid supplier URL'), { code: 'LIVE_UNSAFE_URL' }); }
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== allowedOrigin
    || url.username || url.password || url.hash) {
    throw Object.assign(new Error('supplier URL is not allowed'), { code: 'LIVE_UNSAFE_URL' });
  }
  return url;
}

// method/body — operator kabinetiga kirish (login formasi POST) uchun; qidiruvlar GET bo'lib qoladi
function requestOnce(url, { method = 'GET', body, headers, signal, addresses, timeoutMs, maxResponseBytes }) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const lookup = (hostname, options, callback) => {
      if (hostname.toLowerCase() !== url.hostname.toLowerCase()) {
        return callback(Object.assign(new Error('supplier hostname changed'), { code: 'LIVE_UNSAFE_URL' }));
      }
      if (options && options.all) return callback(null, addresses);
      const address = addresses[0];
      callback(null, address.address, address.family);
    };

    // agent: false — Node'ning umumiy keep-alive agenti ulanishga 5 soniyalik "timeout" qo'yadi va u req.setTimeout'dan
    // oldin ishga tushib, sekin javob beradigan operatorlarni 25 soniya o'rniga 5 soniyada uzib qo'yardi.
    const payload = body == null ? null : Buffer.from(String(body), 'utf8');
    const hasAE = Object.keys(headers || {}).some(name => name.toLowerCase() === 'accept-encoding');
    const allHeaders = Object.assign({}, headers, hasAE ? {} : { 'Accept-Encoding': ACCEPT_ENCODING },
      payload ? { 'Content-Length': String(payload.length) } : {});
    const req = transport.request(url, { method, headers: allHeaders, signal, lookup, agent: false, timeout: timeoutMs }, (res) => {
      const status = res.statusCode || 502;
      const responseHeaders = Object.assign({}, res.headers, {
        getSetCookie: () => res.headers['set-cookie'] || []
      });
      if ([301, 302, 303, 307, 308].includes(status)) {
        res.on('end', () => finish(resolve, {
          status, ok: false, headers: responseHeaders, url: url.href, text: async () => ''
        }));
        res.resume();
        return;
      }

      // Siqilgan bo'lsa — ochiladi; hajm chegarasi ochilgan matnga qo'llanadi (siqilgan "bomba" xotirani to'ldirmasin)
      const decoder = decoderFor(res.headers['content-encoding']);
      const stream = decoder ? res.pipe(decoder) : res;
      let size = 0;
      const chunks = [];
      stream.on('data', chunk => {
        size += chunk.length;
        if (size > maxResponseBytes) {
          const error = Object.assign(new Error('supplier response too large'), { code: 'LIVE_RESPONSE_TOO_LARGE' });
          res.destroy(error);
          if (decoder) decoder.destroy(error);
          finish(reject, error);
          return;
        }
        chunks.push(chunk);
      });
      stream.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        finish(resolve, {
          status, ok: status >= 200 && status < 300, headers: responseHeaders, url: url.href,
          text: async () => body
        });
      });
      res.on('error', error => finish(reject, error));
      if (decoder) decoder.on('error', error => finish(reject, Object.assign(error, { code: error.code || 'LIVE_BAD_ENCODING' })));
    });

    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('supplier request timed out'), { code: 'ETIMEDOUT' })));
    req.on('error', error => finish(reject, error));
    req.end(payload || undefined);
  });
}

function createSafeFetch({ lookup = dns.lookup, request = requestOnce, maxRedirects = 3, maxResponseBytes = 8 * 1024 * 1024, timeoutMs = 25000 } = {}) {
  return async function safeFetch(value, options = {}) {
    const allowedOrigin = options.allowedOrigin;
    let url = validateUrl(value, allowedOrigin);
    let method = String(options.method || 'GET').toUpperCase();
    let body = options.body;
    let headers = options.headers || {};

    for (let redirects = 0; ; redirects++) {
      url = validateUrl(url, allowedOrigin);
      let addresses;
      if (net.isIP(url.hostname)) addresses = [{ address: url.hostname, family: net.isIP(url.hostname) }];
      else addresses = await lookup(url.hostname, { all: true, verbatim: true });
      if (!addresses.length || addresses.some(entry => !isPublicAddress(entry.address))) {
        throw Object.assign(new Error('supplier resolved to a non-public address'), { code: 'LIVE_UNSAFE_ADDRESS' });
      }

      const response = await request(url, {
        method, body, headers, signal: options.signal, addresses, timeoutMs, maxResponseBytes
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      // redirect: 'manual' — yo'naltirish javobi o'zi qaytariladi (login javobidagi cookie'larni o'qish uchun)
      if (options.redirect === 'manual') return response;
      if (redirects >= maxRedirects || !response.headers.location) {
        throw Object.assign(new Error('supplier redirect rejected'), { code: 'LIVE_UNSAFE_REDIRECT' });
      }
      url = new URL(response.headers.location, url);
      // Brauzerdagidek: POST dan keyingi 301/302/303 — GET, tanasiz
      if (method !== 'GET' && response.status !== 307 && response.status !== 308) {
        method = 'GET';
        body = undefined;
        headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^content-(type|length)$/i.test(name)));
      }
    }
  };
}

module.exports = { createSafeFetch, isPublicAddress, requestOnce, validateUrl };
