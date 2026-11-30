# BolCut — Hackathon Submission Checklist

**Event**: Scaler × Wispr Build for Bharat Hackathon  
**Project**: BolCut — *Speak. Edit. Publish.*

## Required Submission Links

- **GitHub Repository URL**: `https://github.com/<your-handle>/bolcut` *(fill in after pushing repository)*
- **YouTube Demo Video URL (≤ 3 min)**: `https://youtu.be/<your-video-id>` *(record following `docs/DEMO.md`)*
- **Pitch Deck URL**: `<Google Slides / Figma Slides / PDF URL>` *(fill in before submission)*
- **Live Deployed Link (Optional)**: `http://localhost:3000` *(local Docker Compose stack; optional cloud URL if deployed)*

## Pre-Submission Verification Checklist

- [x] `docker compose up --build` starts cleanly with zero `.env` file and zero paid API keys.
- [x] All non-negotiable engineering constraints verified (deterministic FFmpeg `spawn` with `shell: false`, immutable `/data/originals`, lazy Whisper `base` INT8 with `/models` cache, optional Claude fallback).
- [x] `.gitignore` excludes `.env`, `node_modules/`, `dist/`, `.next/`, `data/`, `models/`, and third-party `veed/` reference screenshots.
- [x] `pnpm build`, `pnpm typecheck`, `pnpm test`, and Python speech unit tests pass.
- [ ] Record ≤ 3-minute YouTube demo video following [docs/DEMO.md](DEMO.md).
- [ ] Run manual browser + live microphone check (checklist in [docs/TODO.md](TODO.md)).
- [ ] Push clean repository to GitHub and paste URLs above before submitting.
