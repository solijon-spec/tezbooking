/*
 * To'lov cheki rasmini yuborishga tayyorlash: kattaligi 1600 px gacha kichraytiriladi va JPEG qilinadi (telefon rasmi 5–10 MB bo'ladi).
 * Sayt (js/account.js) va firma paneli (js/kabinet.js) uchun umumiy.
 */
(function (global) {
  'use strict';
  const MAX_SIDE = 1600, MAX_CHARS = 1500000;
  function load(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad_image')); };
      img.src = url;
    });
  }
  async function toJpeg(file) {
    if (!file || !/^image\//.test(file.type)) throw new Error('bad_image');
    const img = await load(file);
    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * k));
    cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    for (const q of [0.85, 0.7, 0.5]) {
      const data = cv.toDataURL('image/jpeg', q);
      if (data.length < MAX_CHARS) return data;
    }
    throw new Error('bad_image');
  }
  global.TezReceipt = { toJpeg };
})(window);
