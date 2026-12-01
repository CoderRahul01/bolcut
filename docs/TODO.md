# BolCut — Sequenced TODO Checklist

## Phase 1: Foundation & Vertical Media Slice

- [x] **1.1** Inspect root directory and available tooling
- [x] **1.2** Initialize pnpm monorepo (`pnpm-workspace.yaml`, `package.json`, `tsconfig.base.json`, `.gitignore`, `.dockerignore`, `.env.example`)
- [x] **1.3** Create documentation (`README.md`, `AGENTS.md`, `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/TODO.md`)
- [x] **1.4** Implement `packages/shared` schemas & types (health, video metadata, errors)
- [x] **1.5** Implement `packages/editing-engine` with safe native FFmpeg/FFprobe availability check and media probe
- [x] **1.6** Implement `apps/api` with SQLite persistence, `/health`, `/api/videos` upload + FFprobe validation, and `/api/videos/:id/media` HTTP range streaming
- [x] **1.7** Implement `apps/web` workspace shell (backend health indicator, video upload, asset inspector, range-backed video player)
- [x] **1.8** Implement `services/speech` FastAPI wrapper around Faster Whisper (CPU INT8, lazy model load, persistent `/models` cache)
- [x] **1.9** Configure Dockerfiles and `docker-compose.yml` with named volumes (`bolcut_data`, `bolcut_models`) and zero-`.env` defaults
- [x] **1.10** Add automated tests for media validation, FFprobe extraction, range streaming, and health endpoints
- [x] **1.11** Verify full build, unit/integration tests, and `docker compose up --build` acceptance criteria (including restart persistence)

## Phase 2: Voice Transcription & Deterministic Edit Engine

- [x] **2.1** Extend `packages/shared` and `packages/editing-engine` with validated millisecond editing operations (`trim_start`, `trim_end`, `cut_segment`, `remove_silence`, `normalize_audio`, `reduce_noise`, `zoom`, `set_aspect_ratio`, `undo`), timeline segment mapping, and `spawn` (`shell: false`) FFmpeg pipelines
- [x] **2.2** Extend SQLite persistence and Fastify API (`projects`, `project_revisions`, `render_jobs`, async render polling, transaction lock, revision rollback on failure, undo, MP4 export, and range-backed preview/export media endpoints)
- [x] **2.3** Configure multilingual Whisper `base` (CPU INT8) and verify genuine cold-start & warm speech recognition with persistent `/models` cache and `POST /api/speech/transcribe` proxy
- [x] **2.4** Build deterministic keyless English, Hindi, and Hinglish command planner (numeric words, compound instructions, clarification responses, and optional Claude fallback)
- [x] **2.5** Connect frontend workspace with MediaRecorder mic capture, Wispr Flow-compatible editable command input, recognized speech preview, render job polling, updated video preview, revision history, undo, and MP4 download
- [x] **2.6** Verify full build, typecheck, FFmpeg integration tests, API lifecycle tests, and live Docker Compose end-to-end voice-to-export pipeline

## Phase 3: Professional Frontend and Voice-First Experience

- [x] **3.1** Inspect VEED/Mobbin reference screenshots and establish light lavender/sage design system (`#F8F9FC`, `#FFFFFF`, `#F1F2F7`, `#7058C7`, `#EEE9FA`, `#DCEADF`, `#24232B`, `#777582`, `#E5E4EB`)
- [x] **3.2** Implement compact `TopBar` (BolCut branding, project title, saved/rendering status, Undo, System diagnostics popover, Export/Download MP4)
- [x] **3.3** Implement `LeftToolRail` and contextual panels (`Media` drag-and-drop & thumbnails, `Edit` trim/cut/zoom, `Audio` clarity/denoise/silence, `Ratio` 16:9/9:16/1:1, `History` revisions)
- [x] **3.4** Implement `VideoPreview` center canvas (aspect-ratio-aware sizing, play/pause, volume, fullscreen, quick ratio bar, empty/loading/rendering/error states preserving previous preview)
- [x] **3.5** Implement `VoiceAssistantPanel` (`Edit with voice`, 9 interaction states, conversational history with bullet summaries, clarification banners, mic timer, playback pause during recording, Wispr Flow input, optional speech synthesis)
- [x] **3.6** Implement synchronized `Timeline` (timestamp ruler, click/drag playhead seeking, video segments from `timelineMap`, audio track when present)
- [x] **3.7** Verify `pnpm build`, `pnpm typecheck`, automated tests, and Docker Compose build/health

## Phase 4 & Final Sprint: Intelligent Planning, Video Transcription & Submission Compliance

- [x] **4.1** Diagnose & fix conversational planning failure (`planner.ts`: sentence-aware intent extraction, conversational preambles, self-corrections, follow-ups, multi-provider Claude/Ollama/deterministic architecture)
- [x] **4.2** Implement on-demand uploaded-video transcription with Faster Whisper word-level timestamps (`POST /api/videos/:id/transcribe`, SQLite `video_transcripts` cache, filler-word & topic/intro cut analysis)
- [x] **4.3** Implement compact-video & transcript-cut proposal/confirmation UX (`VoiceAssistantPanel.tsx` Proposed Plan card, removed duplicate clarification banners)
- [x] **4.4** Optimize FFmpeg pipeline (`-c:v copy` for audio-only edits, single-pass combined filters & batch multi-cut `concat`) and benchmark 3-minute 720p talking-head video
- [x] **4.5** Rename `compose.yaml` to `docker-compose.yml`, verify `--env-file /dev/null` zero-secret Docker startup, and audit repository hygiene (`.gitignore`, `.dockerignore`, no secrets or third-party screenshots)
- [x] **4.6** Run full `pnpm build`, `pnpm typecheck`, `pnpm test`, Python speech tests, and 9-case spoken-video acceptance suite
- [x] **4.7** Fix transcript-to-plan React cancellation race, decouple `Planning`/`Transcribing`/`Rendering` UI states, add real `-progress pipe:1` progress + job cancellation, optimize single-pass 480p `ultrafast` preview + `-vn` silence analysis, and implement full-res original-source MP4 export replay (verified on 239.6s 720p video)
- [x] **4.8** Add isolated public demo deployment (`docker-compose.public.yml`, `deploy/public-nginx.conf`, `PUBLIC_DEMO_MODE` signed session cookies, ownership checks, upload/duration/recording/concurrency/rate/storage guards, sanitized `/health`, `no-store` caching, and `docs/DEPLOYMENT.md`) verified over Cloudflare Quick Tunnel

- [x] **4.9** Add timeline-mapped transcript word alignment, verbatim disfluency Faster Whisper prompting (`initial_prompt`), Anthropic `claude-haiku-4-5-20251001` 4096-token Harness loop, OpenRouter frontier + `:free` auto-failover cascade (`PLANNER_PRIORITY`), `scripts/harness_eval.mjs` (`4/4` pass), and single-container cloud image (`deploy/Dockerfile.standalone`), verified end-to-end over public HTTPS Cloudflare Quick Tunnel (`https://bolcut.unideploy.in`, backed by Named Cloudflare Tunnel + Cloudflare Worker Edge Gateway + KV + D1 + Workers AI fallback).

### Manual Browser & Microphone Acceptance Checklist (Run Before Submission)

- [ ] Open `http://localhost:3000` in Chrome/Safari/Firefox at `1440×900` and `1280×800`; confirm no overlapping panels or clipped video player.
- [ ] Upload a real spoken MP4 via drag-and-drop and verify playback + timeline click/drag seeking.
- [ ] Start video playback, click **Speak Edit Command**, confirm playback pauses automatically, elapsed timer increments, and microphone permission denial displays a helpful fallback message when blocked.
- [ ] Speak `"Starting ke 2 seconds hata do aur meri voice clear karo."`, verify recognized speech appears in the editable box (`Awaiting confirmation`), edit if needed, click **Apply Edit**, and observe `Rendering` → `Completed` with updated preview & timeline.
- [ ] Test **Wispr Flow** direct dictation into the editable command box.
- [ ] Test an ambiguous command (`"Zoom in."`) and verify `Clarification required` preserves the active revision.
- [ ] Test `9:16` Reel conversion, **Undo**, and **Export MP4** → **Download MP4** playback locally.
- [ ] Record ≤ 3-minute YouTube demo following `docs/DEMO.md` and populate links in `docs/SUBMISSION.md`.
