# BolCut — Public Hackathon Deployment Guide

This document describes the isolated public demonstration deployment of BolCut running behind a free **Cloudflare Quick Tunnel** on macOS, while keeping the primary local development Docker environment (`docker-compose.yml`) completely untouched.

---

## Live Demonstration URL

- **Public HTTPS URL**: `https://chairman-speaker-grill-interests.trycloudflare.com`
- **Local Public Gateway**: `http://127.0.0.1:8090` (loopback-only; not bound on `0.0.0.0`)
- **Tunnel Mode**: Cloudflare Quick Tunnel (`cloudflared tunnel --url http://127.0.0.1:8090 --no-autoupdate`)

> **Important**: Because this uses a free Quick Tunnel (`trycloudflare.com`), the public hostname is temporary and remains active **only while this Mac is awake, online, and both the `bolcut-public` Docker stack and `cloudflared` process are running**. Restarting `cloudflared` generates a new `trycloudflare.com` URL.

---

## Architecture & Isolation

1. **Single HTTPS Origin (`deploy/public-nginx.conf`)**:
   - External visitors connect exclusively over HTTPS via Cloudflare Tunnel to `bolcut-public-gateway-1` (`nginx:1.27-alpine` on `127.0.0.1:8090`).
   - `/api/*` and `/health` reverse-proxy internally to `http://api:4000` with unbuffered streaming (`proxy_request_buffering off`, `proxy_buffering off`) so uploads, HTTP `206 Partial Content` video range seeking, and MP4 downloads work cleanly over HTTPS.
   - All remaining routes (`/*`) reverse-proxy to `http://web:3000`, built with `NEXT_PUBLIC_API_URL=same-origin` and `NEXT_PUBLIC_DEMO_MODE=true`. External browsers never contact `localhost:4000` or `localhost:8000`.
   - `api`, `speech`, and `web` expose only internal Docker network ports (`expose:`) with **zero host port mappings**.

2. **Strict Separation from Development Environment (`docker-compose.public.yml`)**:
   - Uses a dedicated Docker Compose project (`name: bolcut-public`).
   - Uses dedicated volumes (`bolcut_public_data` for SQLite/media and `bolcut_public_models` for Whisper weights), completely isolated from local dev volumes (`bolcut_data` and `bolcut_models`).
   - Local development containers (`docker-compose.yml` on ports `3000` / `4000` / `8000`) continue running independently.

---

## Security & Session Privacy Model

- **Anonymous Server-Generated Session Cookies (`bolcut_session`)**:
  - When `PUBLIC_DEMO_MODE=true`, the API issues an `HttpOnly`, `SameSite=Lax`, `Secure` (over HTTPS), HMAC-SHA256-signed session cookie (`bolcut_session`) on first API access using an ephemeral per-boot signing key (or `SESSION_SECRET` if provided).
  - Every `videos` and `projects` SQLite row stores `session_id`. All list, read, transcript, range-stream, edit, undo, cancel, export, and download routes enforce strict `session_id` ownership — cross-session requests fail with HTTP `404`.
- **No CDN Caching of Private Media or API Responses**:
  - All `/api/*`, `/health`, preview stream, and export download responses emit `Cache-Control: private, no-store, max-age=0`, `Pragma: no-cache`, and `X-Content-Type-Options: nosniff`.
- **Sanitized Health Diagnostics**:
  - `/health` omits host filesystem paths, binary paths, and host URLs (`storage.dataDir: "isolated"`, `ffmpeg.path: null`, `ffprobe.path: null`).
- **Paid LLM Protection**:
  - Public deployment forces `ANTHROPIC_API_KEY: ""`, `OLLAMA_BASE_URL: ""`, `ALLOW_PUBLIC_LLM: "false"`, and deterministic keyless planning in `@bolcut/editing-engine`.

---

## Public Resource Limits & Guardrails

| Resource | Public Demo Limit | Enforcement |
| :--- | :--- | :--- |
| Max video upload size | **25 MB** | Nginx `30m` headroom + Fastify multipart limit (`413`) |
| Max video duration | **60 seconds** | FFprobe validation in `POST /api/videos` (`400 VIDEO_TOO_LONG`) |
| Max voice command clip | **30 seconds** / **5 MB** | Auto-stop MediaRecorder in UI + `413` in `/api/speech/transcribe` |
| Max uploads per session | **5 videos** | Per-session SQLite count check (`429 SESSION_UPLOAD_LIMIT`) |
| Global storage quota | **500 MB** | Total `/data` directory check + automatic eviction of stale (>1h) sessions (`507`) |
| Concurrency | **2 renders**, **2 transcriptions** (max 1/session) | `DemoConcurrencyGuard` returning HTTP `429 DEMO_BUSY` |
| Rate limits | **25 POST/min** per session (`80/min` global); **300 GET/min** | Sliding-window rate limiter returning `429` + `Retry-After` |
| Bounded timeouts | **120s** edit render / **120s** video STT / **45s** voice STT | AbortController + `SIGKILL` cleanup on FFmpeg child processes |

---

## Starting, Keeping Alive, and Shutting Down

### Start / Restart Public Demo Stack

```bash
docker compose -f docker-compose.public.yml up -d --build
```

Verify containers and gateway health:

```bash
docker compose -f docker-compose.public.yml ps
curl -fsS http://127.0.0.1:8090/health
```

### Start Cloudflare Quick Tunnel

```bash
cloudflared tunnel --url http://127.0.0.1:8090 --no-autoupdate
```

Note the `https://<random>.trycloudflare.com` URL printed in stdout/stderr.

### Uptime & Sleep Prevention (macOS)

Keep the Mac powered and prevent idle sleep while judges test the public link:

```bash
caffeinate -dims
```

### Clean Shutdown

1. Stop `cloudflared` (`Ctrl+C` or `pkill -f "cloudflared tunnel --url http://127.0.0.1:8090"`).
2. Stop the isolated public Docker stack (keep or remove volumes):

```bash
# Stop containers, keep isolated demo volumes
docker compose -f docker-compose.public.yml down

# Or stop AND wipe all temporary public demo media & SQLite data
docker compose -f docker-compose.public.yml down -v
```

### Mandatory Local Judge Startup (Unchanged)

Judges cloning the repository run the full local edition with no `.env` file and full local limits using:

```bash
docker compose up --build
```
