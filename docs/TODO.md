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

## Finale product and design direction

- [ ] Review and agree the proposed voice-first studio and product flow in `docs/FINALE_PRODUCT_DESIGN.md`, including actual reference artwork and supplied videos.
- [ ] Audit the current editor in a real browser and record responsive, accessibility, and first-use findings.
- [ ] Implement and verify the agreed P0 flow and visual changes without weakening the deterministic editing or zero-secret guarantees.
- [ ] Rehearse the real voice-to-export finale demo and verify fallback paths in the presentation environment.
- [x] Add a local video library and responsive studio layout; verify web typecheck, production build, and real FFprobe-backed upload.
- [ ] Verify the new home-to-editor journey, keyboard interaction, and desktop/mobile layouts in an interactive browser; verify microphone and full voice-to-export flow with the speech service running.
- [ ] Design and implement authenticated accounts and cross-device project ownership before presenting a working login or promising durable cloud storage.
- [x] Build the cinematic studio home with generated artwork, real media cards, upload/navigation, and a restyled editor stage; verify web typecheck and production build.
- [ ] Verify the cinematic home and editor interactions at desktop and mobile sizes in an interactive browser, including thumbnails and keyboard focus.
- [x] Inspect the home and editor at 1440×900 and the home at 375 px in an isolated Brave browser; verify opening a video, choosing an edit suggestion, returning home, and no page errors in that journey.
- [ ] Complete keyboard, accessibility, intermediate viewport, microphone, and full edit-to-export browser acceptance checks.
- [x] Refine editor navigation, assistant suggestions and mobile header; verify 1440 px and 375 px browser navigation, suggestion focus, no horizontal overflow, and web typecheck.
- [x] Refine context-aware edit suggestions, aspect-ratio labels, and timeline keyboard behavior; verify short-clip suggestions, aspect-ratio state, keyboard seeking, and web typecheck in the local browser.
- [ ] Verify audio-free suggestion behavior with a real audio-free clip and complete the full microphone-to-export acceptance flow.
- [x] Add drag-and-drop feedback to the studio upload area; verify drag feedback, invalid-media error recovery, and web typecheck in a local browser.
- [x] Preserve gaps between separate transcript-derived filler and topic cut proposals; verify with regression tests and the editing-engine suite.
- [ ] Test multilingual filler and pause proposals against real English, Hindi, and Hinglish recordings, including adjacent speech, before relying on them in the finale.
- [x] Start the current Docker stack and verify a Hinglish trim and undo in the local browser; inspect a real cut proposal, seek to it and keep it.
- [x] Verify in the local browser that excluding a proposed cut clears the stale summary and estimate and warns that separate pause removal may still affect the area.
- [ ] Verify modified proposals with multiple cuts, previous revisions, and render/export outcomes.
- [x] Diagnose the first 30 seconds of the founder recording using the local speech service and compare it with the existing transcript and FFmpeg silence detection; document limitations in `docs/SPEECH_DIAGNOSIS.md`.
- [x] Resolve natural-language pause removal to explicit reviewable cuts, guard recognized speech and reject cuts that discard very short kept segments; verify engine and API regression tests and a real FFmpeg render.
- [x] Verify the local audio tool presents detected pauses and allows exclusion without rendering in the browser.
- [ ] Complete interactive verification with fresh transcription, undo and export using the founder's actual media.
- [x] Reject direct API `remove_silence` operations, reject stale reviewed plans, and preserve short approved cuts; verify API and FFmpeg regressions and the full build, typecheck, and test suites.
- [x] Add explicit project-level consent and revocation for server-configured Claude, pin requests to Anthropic, and require review of external suggestions; verify no call before consent or after revocation, separate-project defaults, proposal accuracy, public-session isolation and the local browser panel with mocked provider responses.
- [x] Add project-consented OpenRouter free router and Nemotron 3 Ultra free choices, enforce zero price ceilings and no paid-model fallback, and verify provider isolation and rate-limit fallback with mocked responses.
- [x] Add a manual external AI JSON plan import with revision validation and review of all operations; verify validation and session isolation in API tests and review, render and undo on a local test clip in the browser.
- [ ] Add direct authenticated CLI/MCP and other provider connections with destination-specific consent and permission controls; test against real providers only with project consent.
- [ ] Complete the full reference-video visual and timing analysis and benchmark multilingual hesitation detection on annotated recordings.
- [x] Add editable SRT caption export aligned to the current revision; verify removed-word and retiming tests, the full build/typecheck/test suites, and a browser download from an edited project.
- [x] Add project-persistent on-screen caption word correction, mapped to source words across edits; verify correction, reopen and SRT download in the browser, render/undo persistence, transcript identity validation, isolation and automated tests.
- [x] Add optional burned-in caption export using the current timeline and saved corrections; verify FFmpeg frame changes, original preservation, API error handling, a local Docker export and the browser export flow. Install Noto fonts for multilingual rendering.
- [ ] Add selectable caption styles; validate caption timing and transcription quality on annotated multilingual footage, and evaluate optional contextual correction suggestions with explicit consent.
- [x] Protect against stale MP4 downloads after caption changes, require finishing an open caption edit before export, preserve keyboard focus, and refine phone layout; verify API regressions, full build/typecheck/tests and browser interaction at desktop and 375 px.
- [x] Review supplied VEED onboarding/workspace images and use task-first AI connection/import navigation; verify the AI drawer and mobile layout locally. See `docs/VEED_REFERENCE_NOTES.md`.
- [x] Add Tight, Balanced, and More space pause-pacing choices to voice planning; verify different detected cuts on generated audio, speech protection, deferred planning, validation, build, typecheck, and the desktop selector.
- [ ] Benchmark pacing choices on annotated real multilingual recordings and validate audible joins with a human editor.
- [ ] Design independent audio/video tracks before implementing reviewable J-cuts and L-cuts; validate audio overlap, sync and export.
- [ ] Add consent-aware reference-video analysis for pacing and structure; evaluate against a fully reviewed reference rather than assuming transcript or sparse frames capture its style.
- [x] Add short audio fades at hard-cut joins without overlapping clips; verify decoded audio around the join, timeline duration, source ranges, the editing-engine regression suite, and typecheck.
- [ ] Have an editor audition join quality on real multilingual speech, including breathy and low-volume word boundaries; validate and correct the previously observed timeline-to-render drift.
- [x] Correct exact cut-boundary source/output mapping and verify incoming-shot and final-endpoint regressions.
- [ ] Benchmark Azure Speech verbatim word timing and Hinglish recognition on project-consented, human-annotated footage; see `docs/AZURE_SPEECH_EVALUATION.md`.
- [x] Improve cut-review hierarchy and labels, keep the selected list position when excluding a cut, and verify jump/keep/discard against a review-only plan in the local browser.
- [ ] Test cut-review layout and keyboard navigation at desktop and narrow phone sizes; improve returning to the preview after jumping to a cut on stacked layouts.
- [x] Fix desktop library anchor scrolling the app out of view; keep sidebar navigation visible and remove narrow-screen horizontal overflow. Verify library/studio links at desktop and phone widths in a browser and rebuild the Docker web app.
- [x] Exercise the 94.9-second founder recording in an isolated local project: transcribe, review pause proposals, render, export 1080p with captions, decode the export, and verify the source hash. Detect and warn about retained sections under 300 ms; verify API tests and browser warning updates on exclusion.
- [ ] Human-audition every join in the founder recording and correct transcript errors before considering any export finished. Investigate the ~31 ms single-pass timeline duration difference and benchmark longer edits and multilingual speech.
- [x] Verify the combined pause-and-filler planner proposes the founder recording's recognized “uh” near source 21.61–22.29s; mark low-confidence vocal tokens and context-dependent Hindi/English words as uncertain, and surface that in cut review.
- [ ] Validate and refine filler boundaries using independently annotated speech and playback: a local before/after experiment still produced an “uh” transcription at the join, while a wider trial caused missing transcription. Do not infer an audible fix from ASR alone.

- [x] Prepare a local speech-cleanup draft when a transcribed clip opens, with uncertain cuts unchecked and contextual playback before approval.
  Test plan: Open the 94.9-second recording, check automatic suggestions at balanced pacing, compare initial selections against confidence, toggle an uncertain cut, play the LinkedIn hesitation in context and discard. Verified in Brave with 26 suggestions and zero edit or export requests.
- [x] Render a before-approval join audition using the hard-cut filters. On the founder recording the local browser decoded the 3-second audition at 375, 390, 768, 1024 and 1440 px. Escape returned to review and no edit or export request was made.
- [x] Verify an isolated captioned founder export with the combined speech planner and selected high-confidence cuts. The source hash was preserved.
- [ ] Verify Azure subscription sign-in, publicly reachable HTTPS, restored backups, sustained concurrent uploads and long-video workloads before general availability.
- [x] Add an optional smooth zoom with an in-and-out ramp using the same operation for preview and export. Test plan: render the 87-second Hackoctober recording, decode its output and run the engine suite. Audible and perceptual sync remain to be reviewed.
