#!/usr/bin/env bash
# GitHub Actions deploy kalitining "forced command"i. Serverda o'rnatiladi:
#   install -m 0755 -o root -g root deploy/gh-deploy.sh /usr/local/sbin/tezbooking-gh-deploy
# /root/.ssh/authorized_keys dagi qator (bitta qator):
#   command="/usr/local/sbin/tezbooking-gh-deploy",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty ssh-ed25519 AAAA... gha-deploy
#
# Bu kalit bilan faqat ikki buyruq bajariladi, boshqa hech narsa:
#   status                 - serverdagi joriy kommit va /api/health
#   deploy <40 belgili SHA> - shu kommitni GitHub'dan olib qo'yadi (faqat ruxsat etilgan branch'dagi kommit)
# Har deploydan oldin kod va bazalar zaxiralanadi; /api/health javob bermasa, eski kod avtomatik qaytariladi.
set -euo pipefail

REPO=${REPO:-https://github.com/solijon-spec/tezbooking.git}
ALLOWED_BRANCHES=${ALLOWED_BRANCHES:-"phase3/owner-console-documents main"}
APP=${APP:-/opt/tezbooking}
DATA=${DATA:-/var/lib/tezbooking}
BKROOT=${BKROOT:-$DATA/backups}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3000/api/health}
SERVICE=${SERVICE:-tezbooking}
SYSTEMCTL=${SYSTEMCTL:-systemctl}
OWNER=${OWNER:-root:root}
LOCK=${LOCK:-/run/tezbooking-gh-deploy.lock}
LOG=${LOG:-/var/log/tezbooking-gh-deploy.log}
KEEP_BACKUPS=${KEEP_BACKUPS:-10}

log() { printf '%s %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG"; }
healthy() { curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; }

read -r action sha extra <<<"${SSH_ORIGINAL_COMMAND:-}" || true

case "${action:-}" in
  status)
    echo "deployed: $(cat "$APP/.deployed-sha" 2>/dev/null || echo unknown)"
    if healthy; then echo "health: ok"; else echo "health: FAIL"; fi
    exit 0 ;;
  deploy) ;;
  *) echo "Ruxsat etilgan buyruqlar: status | deploy <40-hex-sha>"; exit 64 ;;
esac

[[ "${sha:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "SHA 40 ta hex belgi bo'lishi kerak"; exit 64; }
[ -z "${extra:-}" ] || { echo "Ortiqcha argument"; exit 64; }
for bin in git rsync flock curl tar; do command -v "$bin" >/dev/null || { echo "$bin o'rnatilmagan"; exit 69; }; done

exec 9>"$LOCK"
flock -n 9 || { echo "Boshqa deploy ishlayapti"; exit 75; }

work=$(mktemp -d /tmp/tezbooking-gh-deploy.XXXXXX)
trap 'rm -rf "$work"' EXIT
src="$work/src"

log "deploy $sha boshlandi"
git init -q "$src"
refspecs=()
for b in $ALLOWED_BRANCHES; do refspecs+=("+refs/heads/$b:refs/remotes/origin/$b"); done
git -C "$src" fetch -q "$REPO" "${refspecs[@]}" 2>/dev/null || git -C "$src" fetch -q "$REPO" "+refs/heads/${ALLOWED_BRANCHES%% *}:refs/remotes/origin/${ALLOWED_BRANCHES%% *}"
git -C "$src" cat-file -e "$sha^{commit}" 2>/dev/null || { log "XATO: $sha ruxsat etilgan branch'larda topilmadi"; exit 65; }
onbranch=""
for b in $ALLOWED_BRANCHES; do
  if git -C "$src" rev-parse -q --verify "refs/remotes/origin/$b" >/dev/null && \
     git -C "$src" merge-base --is-ancestor "$sha" "refs/remotes/origin/$b"; then onbranch=$b; break; fi
done
[ -n "$onbranch" ] || { log "XATO: $sha ruxsat etilgan branch'da emas"; exit 65; }
git -C "$src" -c advice.detachedHead=false checkout -q "$sha"

[ -f "$src/index.html" ] && [ -f "$src/server/server.js" ] || { log "XATO: kommitda index.html yoki server/server.js yo'q"; exit 65; }
if command -v node >/dev/null; then node --check "$src/server/server.js"; fi

ts=$(date +%Y%m%d-%H%M%S)
bk="$BKROOT/gh-deploy-$ts"
mkdir -p "$bk"
prev=$(cat "$APP/.deployed-sha" 2>/dev/null || echo unknown)
tar -C "$(dirname "$APP")" -czf "$bk/code.tgz" "$(basename "$APP")"
echo "$prev" > "$bk/PREVIOUS_SHA"
as_svc=()
if id tezbooking >/dev/null 2>&1 && command -v runuser >/dev/null; then as_svc=(runuser -u tezbooking --); fi
if [ -f "$APP/server/backup.js" ] && [ -f "$DATA/tezbooking.db" ] && command -v node >/dev/null; then
  "${as_svc[@]}" env DB_FILE="$DATA/tezbooking.db" OWNER_DB_FILE="$DATA/owner-os.db" node "$APP/server/backup.js" >> "$bk/db-backup.log" 2>&1 \
    || { log "XATO: baza zaxirasi olinmadi, deploy to'xtatildi ($bk/db-backup.log)"; exit 70; }
fi
log "zaxira: $bk (oldingi: $prev)"

restore() {
  log "orqaga qaytarilmoqda: $prev"
  mkdir -p "$work/restore"
  tar -C "$work/restore" -xzf "$bk/code.tgz"
  rsync -a --delete --exclude .env --exclude data --exclude node_modules "$work/restore/$(basename "$APP")"/ "$APP"/
  $SYSTEMCTL restart "$SERVICE" || true
}

rsync -a --delete \
  --exclude .git --exclude .github --exclude .env --exclude data --exclude node_modules \
  "$src"/ "$APP"/
chown -R "$OWNER" "$APP"
echo "$sha" > "$APP/.deployed-sha"
$SYSTEMCTL restart "$SERVICE"

ok=0
for _ in $(seq 1 40); do if healthy; then ok=1; break; fi; sleep 1; done
if [ "$ok" != 1 ]; then
  log "XATO: $HEALTH_URL javob bermadi"
  restore
  if healthy; then log "eski versiya tiklandi va ishlayapti"; else log "DIQQAT: tiklangandan keyin ham health javob bermadi"; fi
  exit 1
fi

# Kunlik baza zaxirasi (cron): baza manzillari aniq beriladi. Eski o'rnatishlarda bu qator env'siz edi va backup.js
# server bazasini emas, $APP/data ichidagi faylni qidirardi — har deployda to'g'ri qator borligi tekshiriladi.
CRON_FILE=${CRON_FILE:-/etc/cron.d/tezbooking-backup}
cron_line="17 3 * * * tezbooking DB_FILE=$DATA/tezbooking.db OWNER_DB_FILE=$DATA/owner-os.db /usr/bin/node $APP/server/backup.js >> $DATA/backups/backup.log 2>&1"
if [ -w "$(dirname "$CRON_FILE")" ] && ! grep -qxF "$cron_line" "$CRON_FILE" 2>/dev/null; then
  { printf '%s\n' "$cron_line" > "$CRON_FILE" && chmod 644 "$CRON_FILE" && log "cron: kunlik zaxira qatori yangilandi ($CRON_FILE)"; } \
    || log "DIQQAT: $CRON_FILE yozilmadi"
fi

# Eski gh-deploy zaxiralaridan faqat oxirgi KEEP_BACKUPS tasini qoldiramiz (boshqa zaxiralarga tegilmaydi).
ls -1d "$BKROOT"/gh-deploy-* 2>/dev/null | sort | head -n -"$KEEP_BACKUPS" | xargs -r rm -rf

log "TAYYOR: $sha qo'yildi ($onbranch), oldingi: $prev"
echo "health: ok"
