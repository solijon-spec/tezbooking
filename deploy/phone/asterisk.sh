#!/usr/bin/env bash
# Asterisk'ni TezBooking telefon ko'prigiga (server/voice/phone.js) tayyorlaydi. Ubuntu 24.04, root. Qayta ishga tushirsa bo'ladi.
# Mavjud sozlamaga tegmaydi: faqat tezbooking_*.conf fayllarini yozadi va ularni ulaydi (AVA o'rnatilgan bo'lsa, u ham ishlayveradi).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
[ "$(id -u)" = 0 ] || { echo "root bilan ishga tushiring"; exit 1; }
A=/etc/asterisk; SIR=/etc/tezbooking-phone.env

command -v asterisk >/dev/null || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -yq asterisk; }

if [ ! -f "$SIR" ]; then
  # Sinov telefoni paroli avvalgi to'plamdan olinadi: MicroSIP'ni qayta sozlash shart emas
  T=$(sed -n 's/^TELEFON_PAROL=//p' /srv/tezbooking-ovoz/maxfiy.env 2>/dev/null || true)
  ( umask 077; printf 'PHONE_ARI_PASSWORD=%s\nTELEFON_PAROL=%s\n' "$(openssl rand -hex 20)" "${T:-$(openssl rand -hex 6)}" > "$SIR" )
fi
. "$SIR"

if [ ! -f $A/.tezbooking ]; then
  cp -a $A "$A.zaxira-$(date +%Y%m%d-%H%M%S)"
  printf '[general]\nenabled=yes\nbindaddr=127.0.0.1\nbindport=8088\n' > $A/http.conf
  printf '[general]\nenabled=yes\npretty=no\n' > $A/ari.conf
  printf '[general]\nstatic=yes\nwriteprotect=yes\n' > $A/extensions.conf
  printf '[general]\nrtpstart=10000\nrtpend=10200\n' > $A/rtp.conf
  sed "s/@TELEFON_PAROL@/$TELEFON_PAROL/" pjsip.conf > $A/pjsip.conf
  [ -f $A/pjsip_operator.conf ] || echo '; operator ulanmagan: raqam.sh' > $A/pjsip_operator.conf
  printf '\n[ichki]\n; 600 — o'"'"'z ovozingiz qaytadi\nexten => 600,1,Answer()\n same => n,Echo()\n' >> $A/extensions.conf
  touch $A/.tezbooking
fi

printf '[tezbooking]\ntype=user\nread_only=no\npassword=%s\n' "$PHONE_ARI_PASSWORD" > $A/tezbooking_ari.conf
cat > $A/tezbooking_ext.conf <<'X'
; Mijoz go'shakni ko'targach shu yerga tushadi: ovoz TezBooking'ga (server/voice/phone.js) ulanadi
[tez-agent]
exten => s,1,Answer()
 same => n,AudioSocket(${TEZ_ID},127.0.0.1:9092)
 same => n,Hangup()

; Mijoz o'zi qo'ng'iroq qildi (SIP raqam yoki sinov telefonidan 800)
[tez-kirish]
exten => s,1,Answer()
 same => n,Set(TEZ_ID=${FILTER(0-9a-f\-,${SHELL(cat /proc/sys/kernel/random/uuid)})})      ; UUID() Ubuntu'dagi 20.6 da yo'q
 same => n,AudioSocket(${TEZ_ID},127.0.0.1:9092)
 same => n,Hangup()
exten => _[+0-9].,1,Goto(s,1)

[ichki](+)
exten => 800,1,Goto(tez-kirish,s,1)
X
for x in ari:ari ext:extensions; do
  grep -qs "^#include tezbooking_${x%%:*}.conf" "$A/${x##*:}.conf" || printf '\n#include tezbooking_%s.conf\n' "${x%%:*}" >> "$A/${x##*:}.conf"
done
chown asterisk:asterisk $A/{ari,extensions,pjsip,pjsip_operator,http,rtp,tezbooking_ari,tezbooking_ext}.conf
chmod 640 $A/{ari,extensions,pjsip,pjsip_operator,tezbooking_ari,tezbooking_ext}.conf

# Serverda sayt shu parolni o'z sozlamasidan o'qiydi
if [ -f /etc/tezbooking.env ] && ! grep -q '^PHONE_ARI_PASSWORD=' /etc/tezbooking.env; then printf '\nPHONE_ARI_PASSWORD=%s\n' "$PHONE_ARI_PASSWORD" >> /etc/tezbooking.env; fi

if [ -d /run/systemd/system ]; then systemctl enable -q asterisk; systemctl restart asterisk
else asterisk -rx 'core stop now' >/dev/null 2>&1 || true; sleep 1; asterisk; fi
for _ in $(seq 30); do
  curl -fs -u "tezbooking:$PHONE_ARI_PASSWORD" http://127.0.0.1:8088/ari/asterisk/info >/dev/null && { echo "Asterisk tayyor"; exit 0; }
  sleep 1
done
echo "Asterisk javob bermadi. Tekshirish: journalctl -u asterisk -n 50"; exit 1
