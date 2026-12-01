#!/usr/bin/env sh
set -eu

LISTEN_PORT="${PORT:-7860}"

# Substitute only ${PORT} while keeping nginx variables ($http_host, etc.) intact
sed "s/\${PORT}/${LISTEN_PORT}/g" /etc/nginx/conf.d/default.conf > /tmp/bolcut-nginx.conf
mv /tmp/bolcut-nginx.conf /etc/nginx/conf.d/default.conf

uvicorn app.main:app --app-dir /app/services/speech --host 127.0.0.1 --port 8000 &
SPEECH_PID=$!

API_PORT=4000 API_HOST=127.0.0.1 node /app/apps/api/dist/index.js &
API_PID=$!

PORT=3000 HOSTNAME=127.0.0.1 node /app/apps/web-standalone/apps/web/server.js &
WEB_PID=$!

cleanup() {
  kill -TERM "$WEB_PID" "$API_PID" "$SPEECH_PID" 2>/dev/null || true
}
trap cleanup INT TERM

nginx -g "daemon off;"
