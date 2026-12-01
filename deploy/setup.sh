#!/usr/bin/env bash
# Install TezBooking on Ubuntu 22.04/24.04. Run once as root from a staged project copy.
set -euo pipefail

DOMAIN="${1:-}"
APP=/opt/tezbooking
DATA=/var/lib/tezbooking
ENVF=/etc/tezbooking.env
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[ "$(id -u)" -eq 0 ] || { echo "Run as root: sudo bash deploy/setup.sh"; exit 1; }
if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^([A-Za-z0-9-]+\.)+[A-Za-z]{2,}$ ]]; then
  echo "Invalid domain: $DOMAIN" >&2
  exit 1
fi

echo "==> Installing TezBooking${DOMAIN:+ for $DOMAIN}"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl fail2ban nginx rsync ufw
if [ -n "$DOMAIN" ]; then apt-get install -y certbot python3-certbot-nginx; fi

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -e 'const[a,b]=process.versions.node.split(".").map(Number);if(a<22||(a===22&&b<13)){console.error("Node 22.13+ required: "+process.version);process.exit(1)}'

id tezbooking >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin tezbooking
mkdir -p "$DATA/backups"
chown -R tezbooking:tezbooking "$DATA"
chmod 750 "$DATA"

if [ "$SRC" != "$APP" ]; then
  mkdir -p "$APP"
  rsync -a --delete \
    --exclude .git --exclude .env --exclude data --exclude node_modules \
    --exclude .copilot-azure --exclude .vscode --exclude .hallmark \
    "$SRC"/ "$APP"/
fi
chown -R root:root "$APP"

if [ ! -f "$ENVF" ]; then
  cat > "$ENVF" <<EOF
NODE_ENV=production
PORT=3000
ADMIN_PORT=3001
DB_FILE=$DATA/tezbooking.db
OWNER_DB_FILE=$DATA/owner-os.db
PAYMENT_MODE=manual
TRUST_PROXY=1
COOKIE_SECURE=0
OWNER_EMAIL=
OWNER_PASSWORD_HASH=
ADMIN_PASSWORD=
AGENT_LIVE_WORKERS=0
LIVE_ENABLED_OPERATORS=easybooking,kompas,flykhiva,pegas,asialuxe
LIVE_GLOBAL_CONCURRENCY=4
LIVE_OPERATOR_CONCURRENCY=1
ANTHROPIC_API_KEY=
TELEGRAM_BOT_TOKEN=
SHIELD_ALLOW_IPS=
EOF
fi
chown root:tezbooking "$ENVF"
chmod 640 "$ENVF"

install -d -m 755 /etc/nginx/sites-available /etc/nginx/sites-enabled
if [ -n "$DOMAIN" ]; then
  sed "s/__DOMAIN__/$DOMAIN/g" "$APP/deploy/nginx-domain.conf.template" > /etc/nginx/sites-available/tezbooking
else
  cp "$APP/deploy/nginx-ip.conf" /etc/nginx/sites-available/tezbooking
fi
ln -sfn /etc/nginx/sites-available/tezbooking /etc/nginx/sites-enabled/tezbooking
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx

cat > /etc/fail2ban/jail.d/tezbooking-sshd.conf <<'EOF'
[sshd]
enabled = true
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban

install -d -m 755 /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/tezbooking.conf <<'EOF'
[Journal]
Storage=persistent
SystemMaxUse=1G
SystemMaxFileSize=50M
MaxRetentionSec=14day
EOF
mkdir -p /var/log/journal
systemctl restart systemd-journald

if ! swapon --show --noheadings | grep -q . && [ ! -e /swapfile ]; then
  if ! fallocate -l 2G /swapfile; then
    dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  fi
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

cp "$APP/deploy/tezbooking.service" /etc/systemd/system/tezbooking.service
systemctl daemon-reload
systemctl enable tezbooking
if [ "${DEPLOY_DEFER_START:-0}" != "1" ]; then
  systemctl restart tezbooking
fi

cat > /etc/cron.d/tezbooking-backup <<EOF
17 3 * * * tezbooking DB_FILE=$DATA/tezbooking.db OWNER_DB_FILE=$DATA/owner-os.db /usr/bin/node $APP/server/backup.js >> $DATA/backups/backup.log 2>&1
EOF
chmod 644 /etc/cron.d/tezbooking-backup

ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
if [ -n "$DOMAIN" ]; then ufw allow 443/tcp >/dev/null; fi
ufw --force enable >/dev/null

if [ "${DEPLOY_DEFER_START:-0}" != "1" ]; then
  sleep 2
  systemctl is-active --quiet tezbooking
  curl -fsS http://127.0.0.1/api/health >/dev/null
  echo "TezBooking is active behind Nginx."
else
  echo "Install staged; service start deferred as requested."
fi

if [ -n "$DOMAIN" ]; then
  echo "Nginx is configured for $DOMAIN. After DNS points here, run certbot --nginx -d $DOMAIN."
else
  IP="$(curl -fsS https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
  echo "IP site: http://$IP (sensitive routes require an SSH tunnel until HTTPS is configured)."
fi
