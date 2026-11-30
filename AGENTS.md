# AGENTS.md — BolCut Engineering Guidelines

## Core Principles

1. **Deterministic Editing Engine**: FFmpeg and FFprobe are the sole source of truth for media inspection and transformation. Never simulate successful edits.
2. **Never Execute Arbitrary AI Shell Commands**: All editing operations must map to strongly typed, Zod-validated edit primitives executed via `execFile`/`spawn` with argument arrays (`shell: false`).
3. **Preserve Original Media**: Uploaded originals live in `/data/originals` and are treated as immutable. Derived previews/exports go to `/data/previews` and `/data/exports`; scratch work uses `/data/tmp`.
4. **Zero-Secret Startup**: `docker compose up --build` must start cleanly with no `.env` file and no paid API keys. Any LLM integration (e.g., Claude) must be strictly optional with deterministic local fallback.
5. **Lazy Speech Model Loading**: `services/speech` must boot immediately without downloading large Faster Whisper weights on startup. Load on first transcription request and persist weights in `/models`.
6. **Persistent TODO Tracking**: Keep `docs/TODO.md` updated and mark items `[x]` only after running real builds/tests/verification.
