#!/usr/bin/env bash
# TezBooking: 90bd1d2 -> 33c008b yangilanishini serverga qo'yadi (faqat o'zgargan 8 fayl).
#   - oylik kalendar (js/calendar.js), mehmonxonani nomi bilan qidirish
#   - SAMO operatorlarida eng arzon paketlarni yo'qotmaslik (server/live/samo.js)
#
# Serverda root bilan:
#   curl -fsSL https://raw.githubusercontent.com/solijon-spec/tezbooking/phase3/owner-console-documents/deploy/apply-update.sh -o /tmp/apply-update.sh
#   bash /tmp/apply-update.sh
#
# Xavfsizlik:
#   - Serverdagi fayl kutilgan eski versiyadan farq qilsa (qo'lda tuzatilgan bo'lsa), hech narsa
#     o'zgartirilmaydi va to'xtaydi. Baribir qo'yish uchun: FORCE=1 bash /tmp/apply-update.sh
#   - Eski fayllar /var/lib/tezbooking/backups/update-<vaqt>/ ga saqlanadi.
#   - Qayta ishga tushgandan keyin /api/health javob bermasa, avtomatik orqaga qaytariladi.
set -euo pipefail

APP=${APP:-/opt/tezbooking}
REF=33c008bb0e1c571a673e41d440c73faa88df4a69
RAW=${RAW:-https://raw.githubusercontent.com/solijon-spec/tezbooking/$REF}
BKROOT=${BKROOT:-/var/lib/tezbooking/backups}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3000/api/health}
SERVICE=${SERVICE:-tezbooking}
SYSTEMCTL=${SYSTEMCTL:-systemctl}
OWNER=${OWNER:-root:root}

# fayl | eski sha256 (90bd1d2, NEW = yangi fayl) | yangi sha256 (33c008b)
MANIFEST='
index.html ab20388cd44895e7c087b068fcbca7b566516c766e644def03289e43c07eb036 a0f6ee37e74728d10c4972d318161cf34dc6fc1ec1e76c374dfadaac1d7af630
admin.html 2e9a7aeb5730a7e827f997b275492efd5545851aa3ef9b66ab584100e97ee8ed 92cb01bf75a7702a9d5cfaf05c210efa2ae7f11676e3e1366d7a0fe7f5d3034a
kabinet.html 05f0fe6c33219d64caf14d1e6b54b98a0086f7e7d121d7e98a03fe5232c64bd8 f8084ac274536393d4f9fd5617716ad7905005bc07cdb88df9a3d1cde5d2f3cd
css/styles.css 1985f57db31b538c2b377b5a64635fc4b0e1be1ed76482ad7cd476a1bc63d370 e0dcd467c29b491c115eaafc8c5f182834dcae0f9b9ff3e9b3ed6a69977da4dd
js/app.js a7dc3cac7f56e57815e828ee03f7115e3e0c38b275cceef03c9ba191008411e2 6dbe738970ebeeb1fe498a4ce2904561fffab31fa45d0a0bc34ad63cc7f3ed85
js/i18n.js bae3054e92bb214a817f003e8bff39291745d13b7d933a1ac5d87a714473d189 429b17b0ec057871d870b35d50e4bf9ec0473fd34a7eb7a543fa1a29de6a9929
js/calendar.js NEW 6ec79896cc274956aaaac8b98ce1e298061585152813a32f7649a3937187d504
server/live/samo.js 9967ae813e1b6637466885d0c42282314c8804f3f5a2d9523672eab1c3ac5736 f0c4874b5f9edb2c4fe753fb7d3dcca428a9e4e618640b2818ebf4942888510a
'

say() { printf '%s\n' "$*"; }
sha() { sha256sum "$1" | cut -c1-64; }

if [ "${ALLOW_NON_ROOT:-0}" != 1 ] && [ "$(id -u)" != 0 ]; then
  say "Root bilan ishga tushiring: sudo bash $0"; exit 1
fi
[ -d "$APP" ] || { say "$APP topilmadi"; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

say "1/5 Fayllar GitHub'dan yuklanmoqda ($REF)..."
while read -r f old new; do
  [ -n "$f" ] || continue
  mkdir -p "$TMP/$(dirname "$f")"
  curl -fsSL "$RAW/$f" -o "$TMP/$f"
  got=$(sha "$TMP/$f")
  [ "$got" = "$new" ] || { say "XATO: $f yuklangan nusxasi kutilganidan farq qiladi ($got)"; exit 1; }
done <<< "$MANIFEST"

say "2/5 Serverdagi fayllar tekshirilmoqda..."
drift=0; todo=0
while read -r f old new; do
  [ -n "$f" ] || continue
  if [ -e "$APP/$f" ]; then
    cur=$(sha "$APP/$f")
    if [ "$cur" = "$new" ]; then say "  = $f (allaqachon yangi)"; continue; fi
    if [ "$old" != NEW ] && [ "$cur" != "$old" ]; then say "  ! $f serverda qo'lda o'zgartirilgan"; drift=1; fi
  elif [ "$old" != NEW ]; then
    say "  ! $f serverda yo'q"; drift=1
  fi
  todo=1
done <<< "$MANIFEST"
if [ "$todo" = 0 ]; then say "Hammasi allaqachon yangi. Hech narsa o'zgarmadi."; exit 0; fi
if [ "$drift" = 1 ] && [ "${FORCE:-0}" != 1 ]; then
  say "To'xtadim: yuqoridagi fayllar kutilgan versiyada emas. Hech narsa o'zgartirilmadi."
  say "Baribir qo'yish uchun: FORCE=1 bash $0"
  exit 2
fi

say "3/5 Sintaksis tekshiruvi..."
for f in server/live/samo.js js/app.js js/i18n.js js/calendar.js; do node --check "$TMP/$f"; done

BK="$BKROOT/update-$(date +%Y%m%d-%H%M%S)"
say "4/5 Zaxira: $BK"
mkdir -p "$BK"
: > "$BK/NEW_FILES"
while read -r f old new; do
  [ -n "$f" ] || continue
  if [ -e "$APP/$f" ]; then mkdir -p "$BK/$(dirname "$f")"; cp -p "$APP/$f" "$BK/$f"; else echo "$f" >> "$BK/NEW_FILES"; fi
done <<< "$MANIFEST"

rollback() {
  say "Orqaga qaytarilmoqda..."
  while read -r f old new; do
    [ -n "$f" ] || continue
    if [ -e "$BK/$f" ]; then cp -p "$BK/$f" "$APP/$f"; fi
  done <<< "$MANIFEST"
  while read -r f; do if [ -n "$f" ]; then rm -f "$APP/$f"; fi; done < "$BK/NEW_FILES"
  $SYSTEMCTL restart "$SERVICE" || true
}

say "5/5 O'rnatish va qayta ishga tushirish..."
while read -r f old new; do
  [ -n "$f" ] || continue
  mkdir -p "$APP/$(dirname "$f")"
  install -m 0644 "$TMP/$f" "$APP/$f"
  chown "$OWNER" "$APP/$f" 2>/dev/null || true
done <<< "$MANIFEST"
$SYSTEMCTL restart "$SERVICE"

ok=0
for _ in $(seq 1 30); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
if [ "$ok" != 1 ]; then
  say "XATO: $HEALTH_URL javob bermadi."
  rollback
  say "Eski holat tiklandi. Loglar: journalctl -u $SERVICE -n 80 --no-pager"
  exit 1
fi

say "TAYYOR. Yangilanish qo'yildi, /api/health javob berdi."
say "Qaytarish kerak bo'lsa:"
say "  cd $BK && find . -type f ! -name NEW_FILES -exec cp -p --parents {} $APP/ \\; && rm -f $APP/js/calendar.js && systemctl restart $SERVICE"
