#!/usr/bin/env bash
# Deploy Multi-Agent Command Center on a Debian/Ubuntu VPS (tested target: 2 GB RAM, Debian 13).
# Run as root from the project directory:  sudo bash deploy/install-vps.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root: sudo bash deploy/install-vps.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_VERSION="${NODE_VERSION:-24.22.3}"
DSH_VERSION="${DSH_VERSION:-0.3.0-rc.3}"
MCC_USER="${MCC_USER:-mcc}"
MCC_HOME="/home/${MCC_USER}"
APP_DIR="/opt/mcc"
DATA_DIR="/var/lib/mcc"
ENV_FILE="/etc/mcc/mcc.env"
PORT="${MCC_PORT:-47321}"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

echo "==> Installing base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends curl ca-certificates xz-utils nginx openssl rsync bubblewrap python3

echo "==> Creating user ${MCC_USER}"
if ! id -u "$MCC_USER" >/dev/null 2>&1; then
  useradd --create-home --home-dir "$MCC_HOME" --shell /bin/bash "$MCC_USER"
fi

echo "==> Installing Node ${NODE_VERSION} (${NODE_ARCH})"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v 2>/dev/null)" != "v${NODE_VERSION}" ]; then
  NODE_TAR="node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
  curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_TAR}" -o "/tmp/${NODE_TAR}"
  rm -rf "/opt/node-v${NODE_VERSION}-linux-${NODE_ARCH}"
  tar -xJf "/tmp/${NODE_TAR}" -C /opt
  for bin in node npm npx; do
    ln -sf "/opt/node-v${NODE_VERSION}-linux-${NODE_ARCH}/bin/${bin}" "/usr/local/bin/${bin}"
  done
  rm -f "/tmp/${NODE_TAR}"
fi
node -v
npm -v

echo "==> Installing DSH (${DSH_VERSION}) globally"
npm install -g --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs "@deepseek-ai/dsh@${DSH_VERSION}"
# Node installed under /opt/node-v*; npm's global bin is not in PATH, so link dsh.
NODE_PREFIX="$(dirname "$(dirname "$(npm root -g)")")"
if [ -x "${NODE_PREFIX}/bin/dsh" ]; then
  ln -sf "${NODE_PREFIX}/bin/dsh" /usr/local/bin/dsh
fi
DSH_BIN="$(command -v dsh || true)"
if [ -z "$DSH_BIN" ]; then echo "dsh binary not found after npm install" >&2; exit 1; fi
echo "dsh: ${DSH_BIN} ($(${DSH_BIN} --version 2>/dev/null || echo version-unknown))"

echo "==> Copying project to ${APP_DIR}"
mkdir -p "$APP_DIR"
rsync -a --delete \
  --exclude node_modules --exclude .git --exclude data --exclude workspace \
  --exclude reference --exclude dist-desktop --exclude out --exclude toolchain \
  "${PROJECT_DIR}/" "${APP_DIR}/"

echo "==> Preparing data directories"
mkdir -p "$DATA_DIR" "$DATA_DIR/workspace"
chown -R "${MCC_USER}:${MCC_USER}" "$DATA_DIR"
chmod 700 "$DATA_DIR"

echo "==> Writing ${ENV_FILE}"
mkdir -p /etc/mcc
if [ ! -f "$ENV_FILE" ]; then
  MCC_TOKEN="$(openssl rand -hex 24)"
  cat > "$ENV_FILE" <<EOF
MCC_HOST=127.0.0.1
MCC_PORT=${PORT}
MCC_TOKEN=${MCC_TOKEN}
MCC_DATA_DIR=${DATA_DIR}
MCC_WORKSPACE=${DATA_DIR}/workspace
MCC_DSH_PATH=${DSH_BIN}
MCC_DEFAULT_PROVIDER=deepseek-official
MCC_DEFAULT_MODEL=deepseek-v4-flash
# Fill in a valid DeepSeek API key, then: systemctl restart mcc
DEEPSEEK_API_KEY=
EOF
  chmod 600 "$ENV_FILE"
  echo "Generated a new pairing token."
else
  echo "Keeping existing ${ENV_FILE}."
fi

echo "==> Installing systemd unit"
cp "${PROJECT_DIR}/deploy/mcc.service" /etc/systemd/system/mcc.service
systemctl daemon-reload
systemctl enable mcc
systemctl restart mcc

echo "==> Configuring nginx reverse proxy (port 80)"
sed "s/127.0.0.1:47321/127.0.0.1:${PORT}/" "${PROJECT_DIR}/deploy/nginx-mcc.conf" > /etc/nginx/sites-available/mcc
ln -sf /etc/nginx/sites-available/mcc /etc/nginx/sites-enabled/mcc
if [ -L /etc/nginx/sites-enabled/default ]; then rm -f /etc/nginx/sites-enabled/default; fi
nginx -t
systemctl reload nginx

if [ "${INSTALL_SWAP:-1}" = "1" ]; then
  MEM_KB="$(awk '/MemTotal/ {print $2}' /proc/meminfo)"
  SWAP_KB="$(awk '/SwapTotal/ {print $2}' /proc/meminfo)"
  if [ "$MEM_KB" -lt 2500000 ] && [ "$SWAP_KB" -lt 1048576 ] && [ ! -f /swapfile ]; then
    echo "==> Adding 2 GB swap (recommended for 2 GB RAM)"
    fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    if ! grep -q '^/swapfile ' /etc/fstab; then echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
  fi
fi

echo
echo "==================== DONE ===================="
echo "Service:  systemctl status mcc"
echo "Logs:     journalctl -u mcc -f"
echo "Pairing:  source ${ENV_FILE}; echo \$MCC_TOKEN"
echo "URL:      http://<server-ip>/"
echo
echo "IMPORTANT:"
echo "  1) Set DEEPSEEK_API_KEY in ${ENV_FILE}, then: systemctl restart mcc"
echo "  2) The control plane is behind nginx; port ${PORT} stays on 127.0.0.1 only."
echo "  3) For HTTPS use a domain + certbot, or a Cloudflare Tunnel (recommended)."
echo "  4) Mobile/desktop clients need the URL and MCC_TOKEN from ${ENV_FILE}."
