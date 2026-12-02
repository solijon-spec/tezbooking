#!/usr/bin/env bash
# Admin panel va tur firmalar kirishini internetga ochish (HTTPS ishlagandan keyin, bir marta).
#
#   cd ~/tezbooking && git pull && sudo bash deploy/update.sh && sudo bash deploy/open-admin.sh
#
# Nima qiladi:
#   1. Tekshiradi: nginx'da HTTPS (443) bor, ADMIN_PASSWORD kamida 12 belgi.
#   2. Zaxira: /etc/tezbooking.env va nginx sozlamasi -> /var/lib/tezbooking/backups/open-admin-<vaqt>/
#   3. /etc/tezbooking.env: ADMIN_PORT=0 (admin panel saytning o'zida: https://<domen>/admin), COOKIE_SECURE=1.
#   4. Nginx: admin panel, tur firmalar kirishi, bronlar va tariflar HTTPS orqali ochiladi.
#      Owner konsoli (/owner, /api/owner) avvalgidek faqat serverning o'zidan (SSH tunnel).
#   5. nginx -t xato bersa — hammasi zaxiradan qaytariladi. So'ng xizmat qayta ishga tushadi.
# Qayta ishga tushirsa bo'ladi: allaqachon ochilgan bo'lsa, nginx'ga tegmaydi.
set -euo pipefail

ENVF=/etc/tezbooking.env
NGX=/etc/nginx/sites-available/tezbooking
MARK='# tezbooking: open-admin'

[ "$(id -u)" -eq 0 ] || { echo "Root bilan ishga tushiring: sudo bash deploy/open-admin.sh"; exit 1; }
[ -f "$ENVF" ] || { echo "$ENVF topilmadi"; exit 1; }
[ -f "$NGX" ] || { echo "$NGX topilmadi"; exit 1; }

if ! grep -q 'listen 443' "$NGX" && ! grep -q 'listen \[::\]:443' "$NGX"; then
  echo "HTTPS (443) sozlanmagan. Admin panel va parollar shifrlanmagan HTTP orqali ochilmaydi."
  echo "Avval: certbot --nginx -d <domen>"
  exit 1
fi

pw="$(grep -E '^ADMIN_PASSWORD=' "$ENVF" | tail -n 1 | cut -d= -f2-)"
if [ "${#pw}" -lt 12 ]; then
  echo "ADMIN_PASSWORD bo'sh yoki 12 belgidan qisqa. Internetga ochiladigan panel uchun uzun parol kerak."
  echo "Masalan:  NEW=\$(openssl rand -base64 18); sed -i \"s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=\$NEW|\" $ENVF; echo \$NEW"
  exit 1
fi

TS="$(date +%Y%m%d-%H%M%S)"
BK="/var/lib/tezbooking/backups/open-admin-$TS"
mkdir -p "$BK"
cp -a "$ENVF" "$BK/tezbooking.env"
cp -a "$NGX" "$BK/nginx-tezbooking"
chmod 700 "$BK"
echo "Zaxira: $BK"

restore() {
  echo "Xato — eski sozlamalar qaytarilmoqda"
  cp -a "$BK/tezbooking.env" "$ENVF"
  cp -a "$BK/nginx-tezbooking" "$NGX"
  nginx -t && systemctl reload nginx || true
}
trap 'restore' ERR

set_env() {
  if grep -q "^$1=" "$ENVF"; then sed -i "s|^$1=.*|$1=$2|" "$ENVF"; else printf '%s=%s\n' "$1" "$2" >> "$ENVF"; fi
}
set_env ADMIN_PORT 0
set_env COOKIE_SECURE 1

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# "|| rc=$?" — 3 (allaqachon ochilgan) javobi ERR trap'ni (zaxiradan qaytarish) ishga tushirmasin
rc=0
node "$SRC/open-admin-nginx.js" "$NGX" || rc=$?
case "$rc" in
  0) echo "Nginx: admin panel va tur firmalar yo'llari ochildi (Owner — yopiq)." ;;
  3) echo "Nginx allaqachon ochilgan — o'zgartirilmadi." ;;
  2) echo "Nginx sozlamasida kutilgan yopiq yo'llar qatori topilmadi — qo'lda tekshiring: $NGX"; false ;;
  *) echo "Nginx sozlamasini o'zgartirib bo'lmadi (kod $rc)"; false ;;
esac
grep -qF "$MARK" "$NGX" || { echo "Nginx'da yangi blok yo'q"; false; }

nginx -t
systemctl reload nginx
systemctl restart tezbooking
trap - ERR

sleep 2
systemctl is-active --quiet tezbooking || { echo "Xizmat ishga tushmadi: journalctl -u tezbooking -n 50"; exit 1; }
curl -fsS http://127.0.0.1:3000/api/health && echo
echo
echo "Tayyor. Tur firma paneli: https://<domen>/admin  (saytda yuqoridagi \"Admin panel\" tugmasi)."
echo "Owner panel (ADMIN_PASSWORD): https://<domen>/owner"
echo "Eski Owner Console (/owner-console) avvalgidek faqat SSH tunnel orqali."
