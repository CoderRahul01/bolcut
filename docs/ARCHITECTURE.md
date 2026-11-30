# BolCut — Architecture

## 1. System Overview

BolCut uses a pragmatic three-service Docker Compose architecture backed by local persistent volumes:

```
┌────────────────────────┐      HTTP       ┌──────────────────────────┐
│  apps/web (Next.js)    │ ──────────────► │   apps/api (Fastify)     │
│  Port 3000             │                 │   Port 4000              │
└────────────────────────┘                 │   - Native FFmpeg/FFprobe│
                                           │   - SQLite (/data/db)    │
                                           │   - Range media server   │
                                           └────────────┬─────────────┘
                                                        │ HTTP (internal)
                                                        ▼
                                           ┌──────────────────────────┐
                                           │ services/speech (FastAPI)│
                                           │ Port 8000                │
                                           │ - Faster Whisper (INT8)  │
                                           │ - Lazy model load        │
                                           └──────────────────────────┘
```

## 2. Packages & Services

- **`packages/shared`**: Zod schemas and TypeScript contracts shared between `apps/api` and `apps/web` (health responses, media asset metadata, upload responses, error payloads).
- **`packages/editing-engine`**: Safe, argument-array (`spawn`/`execFile`, `shell: false`) wrappers around native `ffmpeg` and `ffprobe` binaries. Validates probe output with Zod and exposes availability checks.
- **`apps/api`**: Fastify HTTP server:
  - `GET /health` — reports API status, SQLite connectivity, storage readiness, and FFmpeg/FFprobe binary availability & versions.
  - `POST /api/videos` — multipart upload with file size limits, MIME/extension checks, magic-byte & FFprobe validation, immutable persistence in `/data/originals`, metadata stored in SQLite.
  - `GET /api/videos` and `GET /api/videos/:id` — list and inspect persisted video assets.
  - `GET /api/videos/:id/media` — streams the media file with full HTTP `Range` (`206 Partial Content`) support for browser seeking.
- **`apps/web`**: Next.js App Router workspace shell with Tailwind CSS and Lucide icons:
  - Displays backend & FFmpeg/FFprobe health status.
  - Allows uploading a video file with validation feedback.
  - Lists persisted videos and plays the selected video via the API media range URL alongside FFprobe metadata.
- **`services/speech`**: Python FastAPI service wrapping `faster-whisper`:
  - Uses `WHISPER_MODEL` (default `small`), `WHISPER_COMPUTE_TYPE=int8`, `WHISPER_DEVICE=cpu`.
  - Starts instantly without downloading models at startup.
  - Lazily downloads/loads the model on first transcription call into persistent `/models` volume.

## 3. Storage & Persistence

Two named Docker volumes ensure durability across container restarts:
- `bolcut_data` mounted at `/data` in `api`:
  - `/data/db/bolcut.sqlite` — SQLite database
  - `/data/originals/` — immutable original uploads
  - `/data/previews/` — derived previews (Phase 2+)
  - `/data/exports/` — exported MP4s (Phase 2+)
  - `/data/tmp/` — bounded scratch directory for temp processing
- `bolcut_models` mounted at `/models` in `speech`:
  - Persistent HuggingFace / Faster-Whisper model cache.

## 4. Security & Safety Boundaries

- No `shell: true` anywhere in FFmpeg/FFprobe execution.
- Generated UUID asset IDs (`crypto.randomUUID()`) prevent path traversal on disk; user-supplied filenames are sanitized and stored only as metadata.
- Upload byte limits enforced at the multipart parser level (`MAX_UPLOAD_MB`).
- Files failing FFprobe stream validation are immediately removed from disk and rejected with `400 Bad Request`.
