import type { EditOperation } from "@bolcut/shared";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(1).padStart(4, "0")}`;
}

export function formatDurationCompact(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  if (safe >= 60) {
    const mins = Math.floor(safe / 60);
    const secs = Math.round(safe % 60);
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }
  return `${safe.toFixed(1)}s`;
}

export function formatTimerSeconds(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatSec(ms: number): string {
  const sec = ms / 1000;
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

export function formatOperationBullet(op: EditOperation): string {
  switch (op.type) {
    case "trim_start":
      return `Removed first ${formatSec(op.durationMs)}.`;
    case "trim_end":
      return `Removed last ${formatSec(op.durationMs)}.`;
    case "cut_segment":
      return `Cut segment ${formatSec(op.startMs)} to ${formatSec(op.endMs)}.`;
    case "remove_silence":
      return "Removed unnecessary silent pauses.";
    case "normalize_audio":
      return "Enhanced audio clarity and balanced loudness.";
    case "reduce_noise":
      return `Reduced background noise (${op.strength}).`;
    case "zoom":
      return `Applied ${op.scale}x zoom from ${formatSec(op.startMs)} to ${formatSec(op.endMs)}.`;
    case "set_aspect_ratio": {
      const label =
        op.aspectRatio === "9:16"
          ? "9:16 (Reel / Shorts)"
          : op.aspectRatio === "1:1"
            ? "1:1 (Square)"
            : "16:9 (Widescreen)";
      return `Converted canvas to ${label}.`;
    }
    case "undo":
      return "Restored previous project revision.";
  }
}
