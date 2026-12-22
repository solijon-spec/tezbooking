#!/bin/sh
# Serverdagi to'liq operator tekshiruvi — qo'shtirnoqsiz, bitta buyruq bilan ishga tushiriladi (Copilot/PowerShell orqali
# ichma-ich qo'shtirnoqlar yo'qolib qolardi, 2026-12-22). Ishga tushirish (natija faylga, fonda):
#   sudo systemd-run --unit=tb-check3 --quiet -p RuntimeMaxSec=4200 -p User=tezbooking -p WorkingDirectory=/opt/tezbooking \
#     -p EnvironmentFile=/etc/tezbooking.env -p StandardOutput=file:/root/tezbooking-check3.txt -p StandardError=inherit \
#     /bin/sh /opt/tezbooking/scripts/check-run.sh
# Login/parol chiqarilmaydi: skript faqat ilovaning o'z qidiruvini ishlatadi.
cd "$(dirname "$0")/.." || exit 1
run() { echo; echo "===== $* ====="; /usr/bin/node scripts/agent-check.js --nights 7 --adults 2 --rows 2 "$@"; }
run --date 2026-12-27 --all --country ae
run --date 2026-12-27 --all --country ae --children 5
run --date 2026-12-27 --op flykhiva,savtour,crystalbay --country tr
run --date 2027-02-11 --all --country vn --hotel "WYNDHAM GRAND PHU QUOC"
run --date 2027-02-11 --all --country vn
run --date 2027-01-10 --to 2027-01-20 --all --country ae
echo; echo "===== tugadi ====="
