# BolCut

**Speak. Edit. Publish.**

BolCut is a voice-first AI video editing web application built for the **Scaler × Wispr Build for Bharat** hackathon. Creators upload a video, speak natural editing instructions in **English, Hindi, or Hinglish** (via the built-in microphone / Faster Whisper or Wispr Flow dictation), preview deterministic FFmpeg-rendered edits on a synchronized timeline, undo revisions, and export a faststart MP4—with **zero required API keys or `.env` configuration**.

> **Live Demo & Submission Links**
> - **Permanent Live Web App (Cloudflare Named Tunnel + Edge Worker + KV + D1 + Workers AI)**: https://bolcut.unideploy.in
> - **Edge Telemetry**: https://bolcut.unideploy.in/edge-status
> - **YouTube Walkthrough**: https://youtu.be/Qtc3cVmY_2Y
> - **Local One-Command Startup**: `docker compose up --build` → http://localhost:3000 (starts cleanly with no `.env` required; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for public isolation & Cloudflare edge architecture)

---

## The Creator Accessibility Problem

Millions of short-form creators across Bharat shoot videos on their phones in English, Hindi, or Hinglish, yet desktop non-linear editors (NLEs) lock basic edits—trimming dead air, cleaning background noise, or reframing for Reels—behind dense timelines, jargon, and complex menus. BolCut turns natural spoken intent into **verified, non-destructive FFmpeg operations** while keeping a calm, visual studio workspace.

---

## Working Features (Implemented & Verified)

- **Validated Video Upload & Storage**: Multipart upload with file-size limits, extension/MIME checks, FFprobe stream validation, immutable originals in `/data/originals`, and SQLite persistence.
- **Voice-First Assistant (`Edit with voice`)**:
  - Native `MediaRecorder` microphone capture (automatically pauses playback while recording, tracks elapsed recording timer, handles permission denial cleanly).
  - Local multilingual speech recognition (`services/speech` using Faster Whisper `base` CPU `int8` with lazy loading, persistent `/models` cache, and optional word-level timestamps).
  - On-demand uploaded-video speech transcription (`POST /api/videos/:id/transcribe`) cached in SQLite for filler-word detection and intro/topic-based cuts.
  - Editable transcript confirmation box compatible with **Wispr Flow** dictation and direct typing, plus Proposed Plan review cards for compact/transcript cuts.
  - Hybrid intent planner: keyless local conversational extraction (handling introductory chatter, mixed English/Hindi/Hinglish, self-corrections, and follow-ups) with optional **Anthropic Claude** or local **Ollama** provider support.
  - Explicit interaction state machine (`Ready`, `Listening`, `Transcribing`, `Awaiting confirmation`, `Planning`, `Rendering`, `Clarification required`, `Completed`, `Failed`).
- **Deterministic Non-Destructive FFmpeg Engine**:
  - `trim_start`, `trim_end`, `cut_segment`, `remove_silence`, `normalize_audio`, `reduce_noise`, `zoom`, `set_aspect_ratio` (`16:9`, `9:16`, `1:1`), and `undo`.
  - Single-pass compound FFmpeg optimization (`-c:v copy` for audio-only edits; combined filtergraphs for trims/cuts/aspect/audio).
  - Millisecond internal timestamps, source-to-output `timelineMap` tracking, audio-less video safety, and `child_process.spawn` (`shell: false`) execution.
- **Revision Persistence, Undo & Range Streaming**:
  - Versioned `project_revisions` and async `render_jobs` in SQLite, per-project concurrency lock (`409` on overlapping renders), last-valid-revision preservation on failure, and HTTP `206 Partial Content` range streaming for previews and downloadable MP4 exports.
- **Professional Light Workspace**:
  - Compact top bar (status, Undo, optional System diagnostics popover, Export/Download MP4), left tool rail (`Media`, `Edit`, `Audio`, `Ratio`, `History`), aspect-aware video preview, and synchronized bottom timeline with click/drag playhead seeking.

---

## Voice-First User Workflow

1. **Upload**: Drag and drop or select an MP4/MOV/WebM/MKV/M4V video in the **Media** panel.
2. **Speak or Dictate**: Click **Speak Edit Command** (or place your cursor in the command box and dictate with **Wispr Flow**) and issue an instruction in English, Hindi, or Hinglish.
3. **Review & Confirm**: Inspect the recognized transcript and click **Apply Edit** (or press `Enter`). Ambiguous or out-of-range requests return a specific clarification rather than guessing.
4. **Preview & Scrub**: Watch the updated FFmpeg-rendered revision (`Saved · Rev #N`) and scrub the synchronized video/audio timeline.
5. **Undo or Export**: Click **Undo** to revert to any prior revision without touching the original file, or click **Export MP4** → **Download MP4**.

---

## Architecture Overview

```
┌──────────────────────────┐     HTTP      ┌────────────────────────────┐
│  apps/web (Next.js)      │ ────────────► │  apps/api (Fastify)        │
│  Port 3000               │               │  Port 4000                 │
│  - Workspace & Timeline  │               │  - Native FFmpeg/FFprobe   │
│  - MediaRecorder + Wispr │               │  - SQLite (/data/db)       │
└──────────────────────────┘               │  - Async jobs & Range HTTP │
                                           └─────────────┬──────────────┘
                                                         │ HTTP (internal)
                                                         ▼
                                           ┌────────────────────────────┐
                                           │  services/speech (FastAPI) │
                                           │  Port 8000                 │
                                           │  - Faster Whisper (base)   │
                                           │  - CPU INT8, lazy /models  │
                                           └────────────────────────────┘
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/PRD.md](docs/PRD.md) for full details.

---

## Technology Stack

- **Frontend**: Next.js 15, React 19, TypeScript, Tailwind CSS, Lucide Icons
- **Backend**: Fastify 5, TypeScript, Zod, Node.js (`node:sqlite`, `child_process.spawn`)
- **Video Engine**: Native `ffmpeg` and `ffprobe`
- **Speech Recognition**: Python 3.11, FastAPI, `faster-whisper` (CTranslate2 CPU INT8)
- **Workspace & Infra**: `pnpm` monorepo, Docker, Docker Compose

---

## Docker Compose Quickstart

No `.env` file or API keys are required.

```bash
docker compose up --build
```

Services started:
- **Web Editor**: http://localhost:3000
- **Backend API**: http://localhost:4000 (`GET /health`)
- **Speech Service**: http://localhost:8000 (`GET /health`)

---

## Supported Voice Commands

| Intent | English | Hinglish / Romanized Hindi | Hindi (Devanagari) |
| --- | --- | --- | --- |
| Trim Start | *"Remove the first five seconds."* | *"Starting ke 5 seconds hata do."* | *"शुरू के पांच सेकंड हटा दो"* |
| Trim End | *"Remove the last 3 seconds."* | *"Last ke 3 seconds cut karo."* | *"आखिरी के 3 सेकंड काट दो"* |
| Cut Segment | *"Remove from 10 seconds to 15 seconds."* | *"10 se 15 seconds cut karo."* | *"10 से 15 सेकंड तक कट करो"* |
| Voice Clarity | *"Normalize audio."* | *"Meri voice clear karo."* | *"मेरी आवाज़ साफ़ करो"* |
| Denoise | *"Reduce background noise."* | *"Background noise kam karo."* | *"बैकग्राउंड नॉइज़ कम करो"* |
| Remove Silence | *"Remove unnecessary pauses."* | *"Beech ke pauses hata do."* | *"साइलेंस हटा दो"* |
| Zoom | *"Zoom 1.5x from 2 to 6 seconds."* | *"2 se 6 second par zoom karo."* | *"2 से 6 सेकंड ज़ूम करो"* |
| Aspect Ratio | *"Make this an Instagram Reel."* | *"Reel format bana do."* | *"इसे इंस्टाग्राम रील बना दो"* |
| Compact Video | *"This video is too long. Make it more compact."* | *"Video ko chhota aur compact banao."* | *"वीडियो छोटा करो"* |
| Topic / Intro Cut | *"Remove the part where I introduce myself."* | *"Jahan maine introduction diya hai, woh part hata do."* | *"इंट्रो पार्ट हटा दो"* |
| Filler Words | *"Remove unnecessary filler words."* | *"Umm aur uh jaise filler words hatao."* | *"फिलर वर्ड्स हटा दो"* |
| Undo | *"Undo the last edit."* | *"Pichla edit hatao."* | *"अंडू कर दो"* |
| Compound | *"Okay, remove first 5 seconds and make my voice clearer."* | *"Starting ke 5 seconds hata do aur noise kam karo."* | *"स्टार्टिंग के 2 सेकंड्स हटा दो और मेरी वॉइस क्लियर करो"* |

---

## Optional Environment Variables

See [.env.example](.env.example). All variables have safe built-in defaults:

- `NEXT_PUBLIC_API_URL` (default `http://localhost:4000`)
- `API_PORT` (default `4000`), `CORS_ORIGIN` (default `http://localhost:3000`), `MAX_UPLOAD_MB` (default `250`)
- `DATA_DIR` (default `/data` in Docker), `SPEECH_SERVICE_URL` (default `http://speech:8000`)
- `WHISPER_MODEL` (default `base`), `WHISPER_COMPUTE_TYPE` (default `int8`), `WHISPER_DEVICE` (default `cpu`), `WHISPER_CACHE_DIR` (default `/models`)
- `ANTHROPIC_API_KEY` (optional — enables Claude planner fallback)
- `OLLAMA_BASE_URL` & `OLLAMA_MODEL` (optional — enables local Ollama structured-JSON planner fallback)

---

## Third-Party Dependencies & Model Downloads

- **Native Binaries**: `ffmpeg` and `ffprobe` are installed inside the `api` Docker image (`node:22-bookworm-slim` via `apt-get install ffmpeg`). Running tests locally outside Docker requires `ffmpeg` and `ffprobe` on your `PATH`.
- **Whisper Model Download**: `services/speech` boots immediately without downloading weights. On the **first** `/transcribe` request, `faster-whisper` downloads `Systran/faster-whisper-base` (~145 MB) from HuggingFace into the persistent `bolcut_models` volume (`/models`). Subsequent transcriptions reuse `/models` offline (~0.7–0.9s warm CPU latency).

---

## Current Limitations

- Rendering runs synchronously per revision on CPU via FFmpeg (`libx264`/`aac`) rather than real-time WebGL/WebCodecs browser compositing; long 4K clips take longer to render.
- Interactive Chrome visual & `MediaRecorder` microphone verification could not be executed automatically in the build environment because Google Chrome was not installed locally (see [docs/TODO.md](docs/TODO.md) for the manual verification checklist).

---

## Testing Instructions

Run the workspace build, typecheck, and Node/FFmpeg integration tests:

```bash
pnpm build
pnpm typecheck
pnpm test
```

Run Python speech service unit tests inside the `speech` container:

```bash
docker compose exec -T speech python -m unittest discover -s tests -v
```

---

## Troubleshooting

- **First voice transcription takes ~30–45s**: Faster Whisper is lazily downloading the `base` model into `/models` on first run. Subsequent transcriptions take under 1 second.
- **Microphone button shows permission denied**: Allow microphone access in browser site settings, or click the command textarea and dictate directly with **Wispr Flow** (or type a command).
- **Port 3000 / 4000 / 8000 already in use**: Stop conflicting local servers or override `API_PORT` / `SPEECH_PORT` in `.env`.

---

## Future Roadmap (Not Yet Implemented)

- Burned-in Hinglish/Devanagari word-level animated captions (`subtitles`).
- Speed ramping and B-roll / multi-track overlays.
- Transcript-driven semantic text-based video cutting.
- Real-time proxy scrubbing for long-form 4K footage.
