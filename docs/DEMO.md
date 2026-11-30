# BolCut — Under-3-Minute Live Demo Script

**Total Target Runtime**: ~2 minutes 30 seconds  
**Setup Before Demo**: Run `docker compose up --build -d` (no `.env` required) and open `http://localhost:3000`. Have a short 10–15s spoken MP4 ready (e.g. phone clip with an awkward intro, background hum, and pause).

---

### 0:00 – 0:25 | Problem & Workspace Tour
- **Say**: *"Creators across Bharat speak English, Hindi, and Hinglish, but video editors force them to hunt through complex timelines. Meet BolCut: Speak. Edit. Publish."*
- **Show**: Point out the calm light workspace: Media Library on the left, central video preview, synchronized timeline at the bottom, `"Edit with voice"` assistant on the right, and **Export MP4** in the top bar.

### 0:25 – 0:45 | Upload & Real Inspection
- **Do**: Drag and drop the demo MP4 into the **Media** panel.
- **Show**: Video loads into `Saved · Rev #0`, real thumbnail appears in the Media list, and the bottom timeline renders exact Video and Audio (`AAC`) tracks matching the clip duration.

### 0:45 – 1:25 | Voice-First Hinglish Edit (Mic or Wispr Flow)
- **Do**: Click **Play** briefly, then click **Speak Edit Command** (note playback pauses automatically and timer starts) — or dictate with **Wispr Flow** into the command box:
  > *"Starting ke 2 seconds hata do aur meri voice clear karo."*
- **Show**: Recognized speech appears in the editable box (`Awaiting confirmation`). Click **Apply Edit**.
- **Highlight**: Status switches to `Rendering…` while the previous preview remains playable; on completion, `Saved · Rev #1` updates the video preview, shortens the timeline duration by 2 seconds, and shows compact BolCut bullet summaries.

### 1:25 – 1:50 | Clarification Guardrail (No False Edits)
- **Do**: Type or speak an ambiguous command: `"Make it awesome"` → **Apply Edit**.
- **Show**: `Clarification required` badge + amber prompt asking for a concrete supported instruction; `Rev #1` remains completely intact.

### 1:50 – 2:20 | Instagram Reel Conversion + Undo
- **Do**: Click `"Make this an Instagram Reel."` suggestion chip → **Apply Edit**.
- **Show**: Video preview automatically adapts to vertical `9:16` (`720 × 1280`) in `Rev #2`.
- **Do**: Click **Undo** in the top bar → **Show** immediate restoration of `Rev #1` without re-rendering or modifying the original upload.

### 2:20 – 2:45 | Export MP4 & Architecture Note
- **Do**: Click **Export MP4** → wait for **Download MP4** → click to download a real faststart H.264/AAC MP4.
- **Close**: *"Every edit runs deterministically through native FFmpeg with zero paid API keys required."*
