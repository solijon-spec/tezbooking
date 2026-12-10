# Contabo VPS deployment

TezBooking runs as the `tezbooking` service account with SQLite files under
`/var/lib/tezbooking`, Node.js 22.13+, and Nginx proxying to the loopback-only
application ports.

## IP-only staging

Stage a source archive without `.env`, `data`, `.git`, or editor files, then
run `DEPLOY_DEFER_START=1 bash deploy/setup.sh` as root. Install consistent
SQLite snapshots of both production databases into `/var/lib/tezbooking`
before starting the service; startup may apply schema migrations. The setup
script intentionally leaves Owner credentials empty and live workers off
until the operator tests are complete.
Do not enable `TELEGRAM_BOT_TOKEN` on the VPS while another instance polls with
the same token; run a single poller or intentionally switch to a webhook.

At the IP-only stage, Nginx permits public read-only site requests. Owner,
admin, agency, booking, event-stream, and tariff endpoints are restricted to
loopback, so use an SSH tunnel for authenticated testing. Port 3001 is not publicly proxied.
SSH authentication settings are not changed by the setup script.

## Current VPS state

The deployed host is reachable at `http://77.216.157.136`. Eight live workers
are enabled: Easybooking, Kompas, Fly Khiva, Pegas, Asialuxe, Kazunion,
FS Travel, and Savtour. The three newly enabled sources returned successful
read-only searches from the VPS: Kazunion (Turkey, 100 GDS offers), FS Travel
(UAE, 1,000 upstream offers; 700 returned by the agent), and Savtour
(Azerbaijan, 100 non-GDS offers).

Selfie remains disabled and pending after repeated timeouts. Aqua, Crystal Bay,
Prestige, Vietratour, Centrum, and Malva remain disabled pending successful
route checks. Kazunion UAE, Mir Jahon, Rezlive, and Velikolepniy Vek have no
registered live-worker adapter. No CAPTCHA or access control was bypassed; one
Easybooking end-to-end test returned `verification_required`.

The Owner Console contains 19 source records, of which eight are enabled and
verified. Agent workers automatically follow additional result pages and cap
each operator at 700 offers. GDS and charter offers are returned together and tagged by type; sold-out/no-seat
offers are retained but are not bookable. The live HTTP request limiter remains
4 globally and 1 per operator.

SSH password and keyboard-interactive authentication are disabled on this
host. Root and `tezbooking-deploy` key access were verified after reloading
SSH. The pre-change SSH configuration is backed up at
`/root/tezbooking-ssh-backup-20261130/`.

Since 2026-12-01 the site is served at `https://tezbooking.uz` and
`https://www.tezbooking.uz` (Let's Encrypt via `certbot --nginx`, auto-renewed
by `certbot.timer`, expires 2027-03-01 before renewal). HTTP and IP requests
redirect to `https://tezbooking.uz`. Pre-certificate Nginx config:
`/root/nginx-tezbooking.bak-20261201-precert`. Owner/admin/agency routes are
still restricted to loopback and `COOKIE_SECURE` is still 0.

Since 2026-12-02 the HTTPS `listen` lines carry `http2` (`listen 443 ssl http2;`,
`listen [::]:443 ssl http2 ipv6only=on;`). Reason: every open TezBooking tab
keeps one live-update connection (`/api/events`); over HTTP/1.1 Chrome allows
only 6 connections per site, so with several tabs open a new tab's requests
waited forever and the owner panel stayed blank. After re-running
`certbot --nginx` on a new server, add `http2` to both lines again and run
`nginx -t && systemctl reload nginx`. Pre-change config backup:
`/var/lib/tezbooking/backups/nginx-tezbooking.20261202-150624`.

Previously IP-only mode was selected and sensitive application routes remained private. Owner Console authentication is also unconfigured until
an independent owner password hash is set. The Anthropic API key is unset, and
the Telegram bot remains disabled to avoid competing with the local poller.

### 2026-12-01 update

All 15 operators that have a live adapter are enabled (env allowlist and Owner
Console records): the eight above plus Prestige, Selfie, Vietratour, Malva,
Crystal Bay, Centrum and Aqua. Agents now collect up to 800 bookable offers
per operator; sold-out/no-seat offers are dropped for agents and hidden on the
site. The site shows non-GDS (charter) packages by default; GDS packages appear
when the user ticks "GDS packages". `LIVE_GLOBAL_CONCURRENCY` is 8 (per
operator still 1). Read-only checks from the VPS: Prestige (UAE, Egypt,
Vietnam) and Crystal Bay (Vietnam) return offers; Vietratour, Centrum and Aqua
expose no Uzbekistan departures in public search; Malva times out on every
request; Selfie is intermittent. During testing Kompas, Kazunion, Easybooking
and Fly Khiva intermittently answered `verification_required`. Kazunion UAE,
Mir Jahon, Rezlive and Velikolepniy Vek still have no adapter and remain
disabled. Backup: `/var/lib/tezbooking/backups/deploy-20261201/` (code, env)
and `/var/lib/tezbooking/backups/*-2026-12-01.db`.

Agency cabinet logins were added to `/etc/tezbooking.env` (mode 640, never in
git) for Prestige, Kazunion, Selfie, Vietra, FS Travel, Fly Khiva, Crystal
Bay, Easybooking, Centrum and Aqua, alongside the existing Kompas, Pegas and
Asialuxe logins; each was verified by one login from the VPS. Aqua used its
SAMO cabinet at `online.aquatravelplus.com` until 2026-12; that address now redirects
to a new login-only B2B portal (`agency.aqua-travelgroup.com`, not SAMO), so Aqua is marked
`off` in `server/live/index.js` and is no longer queried (an `aqua` entry in
`LIVE_ENABLED_OPERATORS` is still accepted). Savtour, Malva, Best Service and
Bestway rejected the supplied logins and were not stored. Kazunion UAE, the old
Aqua site and Mir Jahon are not SAMO; Buxariy and Etihad were unreachable from
the VPS. Env backup before this change:
`/var/lib/tezbooking/backups/deploy-20261201/etc/tezbooking.env.before-creds`.

## Operator activation

`/etc/tezbooking.env` currently allowlists
`easybooking,kompas,flykhiva,pegas,asialuxe,kazunion,fstravel,savtour,prestige,selfie,vietratour,malva,crystalbay,centrum,aqua`
with `AGENT_LIVE_WORKERS=1` and `AGENT_LIVE_MAX_OFFERS=800`. Before enabling another
source, run a read-only search from this VPS and enable its Owner Console
record only after a successful response. Leave unsupported, blocked, or
timing-out integrations disabled and pending. Never bypass operator
authentication or verification challenges.

The 2026-11-30 deployment backup is
`/var/lib/tezbooking/backups/agent-update-20261130191544/`; it contains the
previous seven runtime files, a protected copy of `/etc/tezbooking.env`, and
consistent snapshots of both databases. A code/config rollback does not need
database restoration; restoring a database snapshot would discard changes
made after that snapshot.

To roll back the runtime files and environment while keeping current database
history, run as root:

```sh
BACKUP=/var/lib/tezbooking/backups/agent-update-20261130191544
systemctl stop tezbooking
cp "$BACKUP/code/server/owner/live-workers.js" /opt/tezbooking/server/owner/live-workers.js
cp "$BACKUP/code/server/owner/normalize.js" /opt/tezbooking/server/owner/normalize.js
cp "$BACKUP/code/server/server.js" /opt/tezbooking/server/server.js
cp "$BACKUP/code/server/live/index.js" /opt/tezbooking/server/live/index.js
cp "$BACKUP/code/js/app.js" /opt/tezbooking/js/app.js
cp "$BACKUP/code/js/data.js" /opt/tezbooking/js/data.js
cp "$BACKUP/code/js/owner.js" /opt/tezbooking/js/owner.js
cp "$BACKUP/etc/tezbooking.env" /etc/tezbooking.env
chmod 600 /etc/tezbooking.env
systemctl start tezbooking
systemctl status tezbooking --no-pager
```

The database snapshots are for recovery only; restoring them requires backing
up the current databases first because it would remove later search history
and Owner Console changes.

## HTTPS after domain approval

Point the chosen domain's A/AAAA records to this server, configure the Nginx
virtual host, and obtain a certificate with Certbot. Only after HTTPS is
working should `COOKIE_SECURE=1` be set and the Owner/agency routes be exposed
publicly. The IP-only Nginx configuration should not be used for authenticated
public access.

## Operations

```sh
systemctl status tezbooking nginx fail2ban
journalctl -u tezbooking -n 100 --no-pager
systemctl restart tezbooking
DB_FILE=/var/lib/tezbooking/tezbooking.db OWNER_DB_FILE=/var/lib/tezbooking/owner-os.db node /opt/tezbooking/server/backup.js
```

The daily backup job uses SQLite `VACUUM INTO` snapshots for both databases
and retains 14 daily copies. Store an additional off-server backup before
significant changes.

## GitHub Actions deploy

`.github/workflows/deploy.yml` deploys a commit from GitHub without anyone
needing a shell on the VPS: it runs `node --test`, then connects as root with
the `DEPLOY_SSH_KEY` secret. On the server that key is pinned in
`/root/.ssh/authorized_keys` to the forced command
`/usr/local/sbin/tezbooking-gh-deploy` (`deploy/gh-deploy.sh`), so it can only
run `status` or `deploy <sha>`. The script accepts only commits reachable from
`phase3/owner-console-documents` or `main`, backs up the code and both
databases to `/var/lib/tezbooking/backups/gh-deploy-*` (keeps the last 10),
rsyncs the commit into `/opt/tezbooking` (excluding `.env`, `data`, `.git`),
restarts the service, and restores the previous code if `/api/health` does not
answer within 40 seconds. Log: `/var/log/tezbooking-gh-deploy.log`.

Trigger: push a tag named `deploy-*` (for example `deploy-20261206-1`) or run
the workflow manually. Required secrets: `DEPLOY_SSH_KEY`, `DEPLOY_HOST`,
`DEPLOY_KNOWN_HOSTS`.
