#!/usr/bin/env bash
# Install ForxFlow directly on a VM (Ubuntu 22.04/24.04 or Debian 12) with systemd + Caddy (auto HTTPS).
# Usage (from the repository root):  sudo DOMAIN=flow.webforxtech.com EMAIL=admin@webforxtech.com ./deploy/install-vm.sh
# Re-running upgrades in place (code is replaced, /var/lib/forxflow data and /etc/forxflow config are kept).
set -euo pipefail
DOMAIN="${DOMAIN:?set DOMAIN=flow.example.com}"
EMAIL="${EMAIL:?set EMAIL=you@example.com}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"
[ "$(id -u)" = 0 ] || { echo "run as root (sudo)"; exit 1; }

echo "==> Installing prerequisites"
apt-get update -y
apt-get install -y ca-certificates curl gnupg debian-keyring debian-archive-keyring apt-transport-https build-essential python3 sqlite3
if ! node -v 2>/dev/null | grep -q '^v22'; then
  # NodeSource apt repository for Node.js 22 LTS (verify the current setup instructions at https://github.com/nodesource/distributions)
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  # Caddy official apt repo (https://caddyserver.com/docs/install#debian-ubuntu-raspbian)
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

echo "==> Creating user and directories"
id forxflow >/dev/null 2>&1 || useradd --system --home /var/lib/forxflow --shell /usr/sbin/nologin forxflow
install -d -o forxflow -g forxflow -m 0700 /var/lib/forxflow
install -d -o root -g forxflow -m 0750 /etc/forxflow

echo "==> Installing application to /opt/forxflow"
rm -rf /opt/forxflow.new && mkdir -p /opt/forxflow.new
cp -r "$SRC/server" "$SRC/bin" "$SRC/web" "$SRC/package.json" "$SRC/package-lock.json" /opt/forxflow.new/
cd /opt/forxflow.new && npm ci --omit=dev --no-audit --no-fund
cd /opt/forxflow.new/web && npm ci --no-audit --no-fund && npm run build && rm -rf node_modules
rm -rf /opt/forxflow.old; [ -d /opt/forxflow ] && mv /opt/forxflow /opt/forxflow.old; mv /opt/forxflow.new /opt/forxflow
chown -R root:root /opt/forxflow

if [ ! -f /etc/forxflow/forxflow.env ]; then
  echo "==> Writing /etc/forxflow/forxflow.env (generated encryption key — back it up in your password manager / Secrets Manager!)"
  KEY="k1:$(head -c 32 /dev/urandom | base64)"
  cat > /etc/forxflow/forxflow.env <<ENV
FORXFLOW_PUBLIC_URL=https://${DOMAIN}
FORXFLOW_ENCRYPTION_KEYS=${KEY}
FORXFLOW_HOST=127.0.0.1
FORXFLOW_PORT=5680
FORXFLOW_TRUST_PROXY=loopback
FORXFLOW_EGRESS_ALLOW_HOSTS=
FORXFLOW_EXECUTION_RETENTION_DAYS=30
ENV
  chown root:forxflow /etc/forxflow/forxflow.env && chmod 0640 /etc/forxflow/forxflow.env
fi

echo "==> Configuring Caddy (HTTPS for ${DOMAIN})"
cat > /etc/caddy/Caddyfile <<CADDY
{
	email ${EMAIL}
}
${DOMAIN} {
	encode zstd gzip
	@metrics path /metrics
	respond @metrics 404
	reverse_proxy 127.0.0.1:5680 {
		transport http {
			read_timeout 330s
		}
	}
	header Strict-Transport-Security "max-age=31536000; includeSubDomains"
}
CADDY

echo "==> Starting services"
cp "$SRC/deploy/systemd/forxflow.service" /etc/systemd/system/forxflow.service
systemctl daemon-reload
systemctl enable --now forxflow
systemctl restart forxflow caddy
sleep 3
curl -fsS http://127.0.0.1:5680/healthz && echo
echo "==> Done. Open https://${DOMAIN} to create the admin account."
echo "    Backups: sudo -u forxflow node /opt/forxflow/server/src/cli.js backup /var/lib/forxflow/backup-\$(date +%F).db"
