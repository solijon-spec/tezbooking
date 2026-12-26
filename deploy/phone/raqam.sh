#!/usr/bin/env bash
# SIP raqamni ulaydi: operator bergan ma'lumotlarni so'raydi va Asterisk'ka yozadi. Avval asterisk.sh (yoki TELEFON-SINOV.bat) ishlagan bo'lsin.
# Serverda: sudo bash deploy/phone/raqam.sh      Windows'da: RAQAM-ULASH.bat      Uzish: ... raqam.sh uzish
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "root bilan ishga tushiring"; exit 1; }
A=/etc/asterisk; SIR=/etc/tezbooking-phone.env; SAYT=/etc/tezbooking.env
[ -f "$SIR" ] && [ -f $A/tezbooking_ext.conf ] || { echo "Avval telefon stansiyasini o'rnating: asterisk.sh yoki TELEFON-SINOV.bat"; exit 1; }

# KALIT=qiymat ni faylga yozadi (eskisi almashadi)
yoz() { local f=$1 k=$2 v=$3 t; t=$(mktemp); grep -v "^$k=" "$f" > "$t" || true; [ -z "$v" ] || printf '%s=%s\n' "$k" "$v" >> "$t"; cat "$t" > "$f"; rm -f "$t"; }
sozla() { local f; for f in "$SIR" "$SAYT"; do [ -f "$f" ] || continue; yoz "$f" PHONE_TRUNK "$1"; yoz "$f" PHONE_CALLER_ID "$2"; done; }
qayta() { asterisk -rx 'core reload' >/dev/null; if [ -f "$SAYT" ]; then systemctl restart tezbooking; fi; }

if [ "${1:-}" = uzish ]; then
  echo '; operator ulanmagan: raqam.sh' > $A/pjsip_operator.conf; sozla '' ''; qayta; echo "Uzildi. Qo'ng'iroqlar yana faqat sinov telefoniga boradi."; exit 0
fi

sora() { local v; while :; do read -rp "$1: " v; v=$(printf %s "$v" | tr -d '[:space:]'); [[ "$v" =~ $2 ]] && break; echo "  Noto'g'ri, qayta yozing." >&2; done; printf %s "$v"; }
echo "SIP operator bergan ma'lumotlarni yozing."
SERVER=$(sora "SIP server (masalan sip.operator.uz yoki sip.operator.uz:5060)" '^[A-Za-z0-9.-]+(:[0-9]{2,5})?$')
LOGIN=$(sora "Login" '^[A-Za-z0-9_.+-]+$')
while :; do read -rsp "Parol (ekranda ko'rinmaydi): " PAROL; echo; [ -n "$PAROL" ] && break; done
RAQAM=$(sora "Mijozga ko'rinadigan raqam (masalan 998712000000)" '^\+?[0-9]{5,15}$')
XOST=${SERVER%%:*}

[ -f $A/pjsip_operator.conf ] && cp -p $A/pjsip_operator.conf $A/pjsip_operator.conf.oldingi
umask 027
cat > $A/pjsip_operator.conf <<X
; raqam.sh yozgan
[operator]
type=endpoint
context=tez-kirish
disallow=all
allow=alaw,ulaw
outbound_auth=operator
aors=operator
from_user=$LOGIN
from_domain=$XOST
direct_media=no
rtp_symmetric=yes
force_rport=yes

[operator]
type=auth
auth_type=userpass
username=$LOGIN
password=${PAROL//;/\\;}

[operator]
type=aor
contact=sip:$SERVER
qualify_frequency=60

[operator]
type=identify
endpoint=operator
match=$XOST

[operator_reg]
type=registration
outbound_auth=operator
server_uri=sip:$SERVER
client_uri=sip:$LOGIN@$SERVER
contact_user=$LOGIN
retry_interval=60
X
chown asterisk:asterisk $A/pjsip_operator.conf; chmod 640 $A/pjsip_operator.conf
sozla operator "$RAQAM"; qayta

echo "Operatorga ulanyapman..."
for _ in $(seq 20); do
  R=$(asterisk -rx 'pjsip show registrations' 2>/dev/null | grep operator_reg || true)
  case "$R" in *Registered*) echo "ULANDI. Endi arizadagi raqamlarga HAQIQIY qo'ng'iroq ketadi (10:00-18:00). Avval o'z raqamingizda sinang."; exit 0 ;; *Rejected*) break ;; esac
  sleep 1
done
echo "Ulanmadi: ${R:-operator javob bermadi}"
echo "Server, login va parolni operator bilan tekshirib, skriptni qayta ishga tushiring."
exit 1
