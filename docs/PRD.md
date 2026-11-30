# BolCut — Product Requirements Document (PRD)

## 1. Vision & Problem Statement

Creators across Bharat often record short-form video on phones and want to make quick cuts, trims, speed adjustments, silence removals, captions, or audio tweaks without wrestling with complex desktop NLE timelines. BolCut enables creators to speak natural instructions in **English, Hindi, or Hinglish** and immediately see real, deterministic edits rendered via FFmpeg.

## 2. Target Users

- Short-form video creators (Reels, Shorts, educational clips) comfortable speaking English, Hindi, or Hinglish.
- Hackathon evaluators verifying end-to-end local execution via Docker Compose.

## 3. Core User Journey

1. **Upload**: User uploads an MP4/MOV/WebM video. Backend validates media and extracts metadata via FFprobe.
2. **Inspect & Play**: User previews the uploaded video with HTTP range seeking.
3. **Voice / Text Instruction** *(Phase 2+)*: User records audio (transcribed by Faster Whisper) or types an instruction in English/Hindi/Hinglish.
4. **Deterministic Edit & Preview** *(Phase 2+)*: Instruction maps to typed edit operations executed by FFmpeg. User previews the updated timeline/video.
5. **Undo / History** *(Phase 2+)*: Original file is untouched; edit stack allows undoing operations cleanly.
6. **Export** *(Phase 2+)*: Export final rendered MP4.

## 4. Non-Negotiable Constraints

- Must start cleanly via `docker compose up --build` without a `.env` file or API keys.
- Core editing functionality must work without paid external APIs.
- Claude integration is strictly optional.
- Never simulate successful video edits; every reported edit must come from real FFmpeg output.
- Preserve original uploaded media files.
- Never execute arbitrary AI-generated shell commands.

## 5. Phased Scope

- **Phase 1 (Foundation)**: Monorepo workspace, Docker Compose stack, native FFmpeg/FFprobe health checks, persistent SQLite + media storage, validated video upload with FFprobe metadata, HTTP range streaming playback, lazy-loading Faster Whisper service, basic frontend workspace shell, and tests.
- **Phase 2+ (Planned)**: Speech-to-text endpoint integration, deterministic intent parser (English/Hindi/Hinglish + optional Claude), FFmpeg edit operations (trim, cut, speed, mute/audio, subtitles), undo stack, and MP4 export.
