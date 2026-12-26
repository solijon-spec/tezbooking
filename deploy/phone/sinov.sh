#!/usr/bin/env bash
# Kompyuterda sinash: TELEFON-SINOV.bat shu faylni WSL Ubuntu ichida, root sifatida chaqiradi.
# Kod Windows papkasidagi git'dan olinadi, sayt Ubuntu ichida ishlaydi: telefon ko'prigi Asterisk bilan bitta tizimda turishi kerak.
set -uo pipefail
MANBA=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
UY=/srv/tezbooking-sinov; NODE=/opt/tezbooking-node
tugat() { echo; printf '\033[1;31m%s\033[0m\n' "$*"; read -rp "Yopish uchun Enter bosing..." _; exit 1; }
kok() { printf '\n\033[1;36m%s\033[0m\n' "$*"; }

if [ ! -d /run/systemd/system ]; then
  grep -qs '^systemd=true' /etc/wsl.conf && tugat "systemd ishga tushmadi. PowerShell'da: wsl --update"
  printf '\n[boot]\nsystemd=true\n' >> /etc/wsl.conf; exit 10      # .bat Ubuntu'ni qayta yoqadi
fi
grep -qE '^GEMINI_API_KEY=[^[:space:]]' "$MANBA/.env" 2>/dev/null || tugat ".env faylida GEMINI_API_KEY yo'q: $MANBA/.env"

kok "1/3  Telefon stansiyasi (Asterisk)"
for p in git curl xz; do command -v $p >/dev/null || YOQ="${YOQ:-} ${p/xz/xz-utils}"; done
[ -z "${YOQ:-}" ] || { apt-get update -q && apt-get install -yq $YOQ; } || tugat "O'rnatib bo'lmadi:$YOQ"
bash "$MANBA/deploy/phone/asterisk.sh" || tugat "Asterisk tayyor emas"

kok "2/3  Node.js va TezBooking"
"$NODE/bin/node" -e 'const [a,b]=process.versions.node.split(".");process.exit(a>22||(a==22&&b>=13)?0:1)' 2>/dev/null || {
  case "$(uname -m)" in x86_64) ARX=x64 ;; aarch64) ARX=arm64 ;; *) tugat "Protsessor turi noma'lum" ;; esac
  T=$(mktemp -d); URL=https://nodejs.org/dist/latest-v22.x
  curl -fsS "$URL/SHASUMS256.txt" | grep "linux-$ARX.tar.xz$" > "$T/sum" || tugat "nodejs.org ochilmadi"
  F=$(awk '{print $2}' "$T/sum")
  curl -f# -o "$T/$F" "$URL/$F" && ( cd "$T" && sha256sum -c --quiet sum ) || tugat "Node.js yuklanmadi"
  rm -rf "$NODE"; mkdir -p "$NODE"; tar -xJf "$T/$F" -C "$NODE" --strip-components=1; rm -rf "$T"
}
git config --global --get-all safe.directory | grep -qxF "$MANBA/.git" || { git config --global --add safe.directory "$MANBA"; git config --global --add safe.directory "$MANBA/.git"; }
[ -d "$UY/.git" ] || git init -q "$UY"
git -C "$UY" fetch -q "$MANBA" HEAD && git -C "$UY" reset -q --hard FETCH_HEAD || tugat "Kodni ko'chirib bo'lmadi"
( umask 077; tr -d '\r' < "$MANBA/.env" > "$UY/.env" )

. /etc/tezbooking-phone.env
kok "3/3  Tayyor. Bu oynani yopmang."
cat <<M
  Sayt:       http://localhost:3100/admin#leads   (demo / demo12345)
  MicroSIP:   Add account
                SIP server, Domain:   $(hostname -I | awk '{print $1}')
                Username, Login:      1001
                Password:             $TELEFON_PAROL
              600 - o'z ovozingiz qaytadi,  800 - AI bilan gaplashasiz
M
TRUNK=
if [ -n "${PHONE_TRUNK:-}" ]; then
  echo; read -rp "  SIP raqam ulangan. Arizadagi HAQIQIY raqamlarga qo'ng'iroq qilinsinmi? (ha / Enter - yo'q) " J
  [ "$J" = ha ] && TRUNK=$PHONE_TRUNK
fi
if [ -n "$TRUNK" ]; then printf '\n\033[1;31m  JONLI: qo'"'"'ng'"'"'iroq haqiqiy mijozlarga ketadi.\033[0m\n'
else echo "  SINOV: qo'ng'iroq mijozga ketmaydi, faqat MicroSIP jiringlaydi."; fi
cd "$UY" && PHONE_ARI_PASSWORD="$PHONE_ARI_PASSWORD" PHONE_CALLER_ID="${PHONE_CALLER_ID:-}" PHONE_TRUNK="$TRUNK" VOICE_AGENCY=demo exec "$NODE/bin/node" server/demo.js
