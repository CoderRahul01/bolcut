#!/usr/bin/env sh
set -eu

LISTEN_PORT="${PORT:-7860}"

mkdir -p /data/db /data/originals /data/previews /data/exports /data/tmp /models \
  /tmp/nginx-client-body /tmp/nginx-proxy /tmp/nginx-fastcgi /tmp/nginx-uwsgi /tmp/nginx-scgi

sed "s/\${PORT}/${LISTEN_PORT}/g" /app/deploy/nginx-standalone.conf.template > /tmp/nginx-standalone.conf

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

nginx -c /tmp/nginx-standalone.conf -g "daemon off;"
