#!/usr/bin/env bash
# Installe le plugin yt-dlp bgutil-ytdlp-pot-provider (gratuit, open source) et
# démarre son serveur Node local sur 127.0.0.1:4416 (port par défaut du plugin).
# Le plugin utilise ce serveur automatiquement ; le script de génération est aussi
# disponible dans ~/bgutil-ytdlp-pot-provider/server comme repli.
set -euo pipefail

VERSION="${BGUTIL_VERSION:-2.0.2}"
POT_URL="${BGUTIL_POT_URL:-http://127.0.0.1:4416}"
DEST="${HOME}/bgutil-ytdlp-pot-provider"

python -m pip install --quiet -U "bgutil-ytdlp-pot-provider==${VERSION}"

if curl -fsS "${POT_URL}/ping" >/dev/null 2>&1; then
  echo "Serveur PO token bgutil déjà joignable sur ${POT_URL}."
  exit 0
fi

if [ ! -d "${DEST}/server" ]; then
  git clone --depth 1 --single-branch --branch "${VERSION}" \
    https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git "${DEST}"
fi

cd "${DEST}/server"
npm ci --no-audit --no-fund
npx tsc

nohup node build/main.js --host 127.0.0.1 --port 4416 >/tmp/bgutil-pot.log 2>&1 &
echo $! >/tmp/bgutil-pot.pid

for _ in $(seq 1 40); do
  if curl -fsS "${POT_URL}/ping"; then
    echo
    echo "Serveur PO token bgutil prêt sur ${POT_URL}."
    exit 0
  fi
  if ! kill -0 "$(cat /tmp/bgutil-pot.pid)" 2>/dev/null; then
    echo "Le serveur bgutil s'est arrêté :" >&2
    cat /tmp/bgutil-pot.log >&2 || true
    exit 1
  fi
  sleep 1
done

echo "Le serveur bgutil n'est pas joignable sur ${POT_URL} :" >&2
cat /tmp/bgutil-pot.log >&2 || true
exit 1
