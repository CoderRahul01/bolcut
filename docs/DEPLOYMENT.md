# BolCut — Public Hackathon Deployment Guide

This document describes the isolated public demonstration deployment of BolCut running behind a free **Cloudflare Quick Tunnel** on macOS, while keeping the primary local development Docker environment (`docker-compose.yml`) completely untouched.

---

## Live Demonstration URL

- **Permanent Public HTTPS URL**: `https://bolcut.unideploy.in`
- **Cloudflare Edge Status Endpoint**: `https://bolcut.unideploy.in/edge-status`
- **Local Public Gateway**: `http://127.0.0.1:8090` (loopback-only; not bound on `0.0.0.0`)
- **Cloudflare Edge Stack (`deploy/cloudflare-worker/`)**:
  - **Named Cloudflare Tunnel (`bolcut`)**: permanent `CNAME bolcut.unideploy.in` routed to `32efbd76-0a64-46cc-b7c3-d869e80c6a33.cfargotunnel.com` (survives restarts without changing URL; credentials kept outside git in `~/.cloudflared/`).
  - **Cloudflare Worker (`bolcut-edge-gateway`)**: caches static assets (`/_next/static/*`, `/logo.png`) at edge PoPs, forces `Cache-Control: private, no-store, max-age=0` + security headers on `/api/*` and media streams, and renders a branded auto-refresh fallback page if the origin briefly restarts.
  - **Cloudflare Workers AI (`env.AI`)**: edge GPU fallback endpoint (`POST /__edge-ai/plan`, bearer-protected via Worker Secret `CF_EDGE_AI_SECRET`) running `@cf/meta/llama-3.3-70b-instruct-fp8-fast` and `@cf/qwen/qwen2.5-coder-32b-instruct` inside BolCut's Harness Cascade.
  - **Cloudflare KV (`BOLCUT_EDGE_KV`) & D1 (`bolcut-edge-db`)**: stores non-PII edge PoP telemetry, route latency metrics, and last Workers AI invocation status without touching private video/audio bytes.

> **Important**: `https://bolcut.unideploy.in` uses a permanent domain DNS route pointing to this Mac's Named Cloudflare Tunnel, so the hostname never changes on restart; keep Docker Desktop and your Mac awake/online until judging completes. For laptop-independent hosting, see **Laptop-Off 24/7 Cloud Deployment** below.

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
- **AI planning and project consent**:
  - Project commands use the local deterministic planner by default. A server operator can configure `ANTHROPIC_API_KEY` and optionally `ANTHROPIC_MODEL`, or `OPENROUTER_API_KEY`. The creator must explicitly choose and consent to a destination in the AI panel for each project.
  - Eligible requests send the instruction, recent commands, video metadata and transcript excerpts to Anthropic or OpenRouter and its selected model provider. Video and audio files are not sent to the planner. Responses are validated and presented for review. Disconnecting returns the project to local planning; a request already sent cannot be recalled.
  - OpenRouter choices are pinned to `openrouter/free` or `nvidia/nemotron-3-ultra-550b-a55b:free`, with zero prompt/completion/request/image price ceilings and no fallback to paid models or another provider. Free endpoints can be rate limited or unavailable and have their own data policies. Claude API use may incur charges. The configured speech service is separate and receives audio when transcription is requested.
  - Public demo mode disables cloud planning unless the operator explicitly sets `ALLOW_PUBLIC_LLM=true`. [External AI plans](./EXTERNAL_AI_PLANS.md) can also be pasted for review without enabling a provider; this is not an MCP or CLI integration.

---

## Public Resource Limits & Guardrails

| Resource | Public Demo Limit | Enforcement |
| :--- | :--- | :--- |
| Max video upload size | **100 MB** | Nginx `110m` headroom + Fastify multipart limit (`413`) |
| Max video duration | **240 seconds** | FFprobe validation in `POST /api/videos` (`400 VIDEO_TOO_LONG`) |
| Max voice command clip | **45 seconds** / **10 MB** | Auto-stop MediaRecorder in UI + `413` in `/api/speech/transcribe` |
| Max uploads per session | **8 videos** | Per-session SQLite count check (`429 SESSION_UPLOAD_LIMIT`) |
| Global storage quota | **1500 MB** | Total `/data` directory check + automatic eviction of stale (>1h) sessions (`507`) |
| Concurrency | **2 renders**, **2 transcriptions** (max 1/session) | `DemoConcurrencyGuard` returning HTTP `429 DEMO_BUSY` |
| Rate limits | **25 POST/min** per session (`80/min` global); **300 GET/min** | Sliding-window rate limiter returning `429` + `Retry-After` |
| Bounded timeouts | **180s** edit render / **240s** export / **120s** video STT / **45s** voice STT | AbortController + `SIGKILL` cleanup on FFmpeg child processes |

---

## Laptop-Off 24/7 Cloud Deployment (Zero Paid Hosting Needed)

Because a local Mac + Cloudflare Tunnel stops when the MacBook powers off or sleeps, BolCut includes a self-contained single-container cloud image ([deploy/Dockerfile.standalone](../deploy/Dockerfile.standalone)) bundling Nginx + Faster Whisper + Fastify API + Next.js on `$PORT` (default `7860`):

1. **Free Hugging Face Docker Space (16 GB RAM, 2 vCPU, zero credit card)**:
   - Create a **Docker** Space on Hugging Face.
   - Use `deploy/Dockerfile.standalone` as `Dockerfile` at the root (or point `app_port: 7860` in `README.md` frontmatter).
   - Add optional repository secrets in Space Settings: `OPENROUTER_API_KEY` (plus `OPENROUTER_FREE_ONLY=true` or frontier+free cascade) and/or `ANTHROPIC_API_KEY`.
   - Once built, the Space stays live 24/7 at `https://<user>-bolcut.hf.space` even with your laptop powered completely off.
2. **Offline Harness Evaluation (`google-research/harness2` Pattern)**:
   - Run `pnpm --filter @bolcut/editing-engine build && node scripts/harness_eval.mjs` to score disfluency recall, Hinglish intent parsing, and repair loops before swapping models or prompts.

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

## Azure sponsorship deployment

From the repository root, sign in with Azure CLI, select the sponsorship subscription and set `AZURE_SUBSCRIPTION_ID` to its ID. Run `deploy/azure/provision.sh` from the pushed release commit. The script provisions a single Ubuntu VM, an OS disk and a public IP. These resources incur ongoing charges. The default region is Central India and the VM size is Standard_B2as_v2 with a 64 GiB Standard SSD. The public stack has one host, a static IPv4 address and local CPU transcription. At 730 hours/month the December 2026 Central India retail rates imply about USD 44.85/month before disk operations, network traffic, taxes and optional services. Recheck rates before deploying. Budget alerts notify the billing owner when configured and do not stop resources. Override with `AZURE_LOCATION` and `AZURE_VM_SIZE` for regional availability. The generated HTTPS hostname is separate from the existing demo domain.

The VM runs the isolated public Compose stack, generates a session signing secret on disk, and keeps media and model files on the VM volume across container restarts. Cloud planners start disabled. Project storage uses the public demo retention policy. Treat the VM as a single-host deployment until backup restoration and host replacement have been rehearsed.

### Test plan

Check the printed HTTPS health response, open a fresh browser session, upload a short clip, preview a join, approve, export and download. Verify a second browser session cannot list the first upload. Verify reopening the first session after an API restart. Before accepting customer projects, restore the volume from backup onto a replacement host and repeat the export.
