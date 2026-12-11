"use client";

import type { AspectRatio, CaptionCorrection, CaptionCue, VideoMetadata } from "@bolcut/shared";
import { CaptionOverlay } from "./CaptionOverlay";
import {
  AlertCircle,
  Film,
  Loader2,
  Maximize,
  Pause,
  Play,
  Upload,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useRef, useState } from "react";
import { formatTimecode } from "@/lib/format";

interface VideoPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  mediaSrc: string | null;
  metadata: VideoMetadata | null;
  currentTimeSec: number;
  isPlaying: boolean;
  isLoadingProject: boolean;
  isRendering: boolean;
  renderProgressPct?: number;
  renderProgressStage?: string | null;
  isUploading: boolean;
  errorMessage: string | null;
  onTogglePlay: () => void;
  onTimeUpdate: (timeSec: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onSelectAspectRatio: (ratio: AspectRatio) => void;
  onUploadFile: (file: File) => void;
  captionCues: CaptionCue[];
  onSaveCaption: (correction: CaptionCorrection) => Promise<void>;
  onCaptionEditingChange: (editing: boolean) => void;
}

export function VideoPreview({
  videoRef,
  mediaSrc,
  metadata,
  currentTimeSec,
  isPlaying,
  isLoadingProject,
  isRendering,
  renderProgressPct,
  renderProgressStage,
  isUploading,
  errorMessage,
  onTogglePlay,
  onTimeUpdate,
  onPlayStateChange,
  onSelectAspectRatio,
  onUploadFile,
  captionCues,
  onSaveCaption,
  onCaptionEditingChange,
}: VideoPreviewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const durationSec = metadata?.durationSec ?? 0;

  function activeAspectRatio(): AspectRatio | null {
    if (!metadata) return null;
    if (metadata.width === metadata.height) return "1:1";
    return metadata.height > metadata.width ? "9:16" : "16:9";
  }

  function handleMuteToggle() {
    const el = videoRef.current;
    if (!el) return;
    const nextMuted = !isMuted;
    el.muted = nextMuted;
    setIsMuted(nextMuted);
  }

  function handleVolumeChange(val: number) {
    const el = videoRef.current;
    setVolume(val);
    if (el) {
      el.volume = val;
      if (val > 0 && isMuted) {
        el.muted = false;
        setIsMuted(false);
      }
    }
  }

  function handleFullscreen() {
    const el = stageRef.current ?? videoRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (el.requestFullscreen) {
      void el.requestFullscreen();
    }
  }

  if (!mediaSrc || !metadata) {
    return (
      <div className="studio-empty flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        <div className="w-full max-w-2xl text-center">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#ddd5ee] bg-white/70 px-3 py-1.5 text-xs font-semibold text-[#6952aa]">
            <Sparkles className="h-3.5 w-3.5" /> YOUR CREATIVE SPACE
          </div>
          <h1 className="text-3xl font-semibold tracking-[-0.045em] text-[#252135] sm:text-4xl">A better edit starts here.</h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-[#706c7d]">Bring your video. Tell BolCut what you have in mind. Make something worth sharing.</p>
          <label
            onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => { e.preventDefault(); setDragActive(false); const file = e.dataTransfer.files?.[0]; if (file) onUploadFile(file); }}
            className={`upload-stage group mx-auto mt-8 flex w-full max-w-lg cursor-pointer flex-col items-center rounded-[24px] border border-dashed px-8 py-10 text-center ${dragActive ? "border-[#7058C7]" : "border-[#c9c0dd]"}`}
          >
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#eae3f8] text-[#7058C7]">
              {isUploading ? <Loader2 className="h-6 w-6 animate-spin" /> : <Film className="h-6 w-6" />}
            </div>
            <h2 className="text-base font-semibold text-[#252135]">{isUploading ? "Uploading and inspecting your video…" : "Drop your video here"}</h2>
            <p className="mt-2 text-sm text-[#777183]">or browse your files to get started</p>
            <span className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#7058C7] px-5 py-3 text-sm font-semibold text-white"><Upload className="h-4 w-4" /> Choose a video</span>
            <span className="mt-5 text-xs text-[#777183]">MP4, MOV, WebM, MKV or M4V</span>
            <input type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v" className="sr-only" disabled={isUploading} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onUploadFile(file); }} />
          </label>
          <p className="mt-6 text-xs text-[#777183]">YOUR VIDEO · YOUR WORDS · YOUR STORY</p>
        </div>
      </div>
    );
  }

  const ratio = activeAspectRatio();

  return (
    <div
      ref={stageRef}
      className="studio-stage relative flex flex-1 flex-col items-center justify-center overflow-hidden px-6 py-4"
    >
      {/* Status / Error overlay pill */}
      {isRendering && (
        <div className="absolute top-3 z-20 inline-flex items-center gap-2 rounded-full border border-[#7058C7]/30 bg-white/95 px-3.5 py-1.5 text-xs font-medium text-[#7058C7] shadow-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>
            {renderProgressStage || "Rendering updated preview"}
            {typeof renderProgressPct === "number" && renderProgressPct > 0
              ? ` · ${renderProgressPct}%`
              : "…"}
            {" · Previous revision remains playable"}
          </span>
        </div>
      )}

      {!isRendering && isLoadingProject && (
        <div className="absolute top-3 z-20 inline-flex items-center gap-2 rounded-full border border-[#E5E4EB] bg-white px-3.5 py-1.5 text-xs text-[#777582] shadow-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#7058C7]" />
          Loading project revision…
        </div>
      )}

      {(errorMessage || mediaError) && (
        <div className="mb-2 flex max-w-xl items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-700">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{mediaError || errorMessage}</span>
        </div>
      )}

      {/* Video Player Canvas */}
      <div className="flex min-h-0 w-full flex-1 items-center justify-center" style={{ containerType: "size" }}>
        <div className="relative flex max-h-full max-w-full items-center justify-center" style={metadata ? { width: `min(100cqw, ${100 * metadata.width / metadata.height}cqh)`, aspectRatio: `${metadata.width} / ${metadata.height}` } : undefined}>
        <video
          ref={videoRef}
          key={mediaSrc}
          src={mediaSrc}
          playsInline
          preload="metadata"
          onClick={onTogglePlay}
          onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime)}
          onPlay={() => onPlayStateChange(true)}
          onPause={() => onPlayStateChange(false)}
          onEnded={() => onPlayStateChange(false)}
          onLoadedData={() => setMediaError(null)}
          onError={() =>
            setMediaError("Could not load preview media stream from backend.")
          }
          className="h-full w-full max-h-full max-w-full cursor-pointer rounded-xl border border-[#E5E4EB] bg-[#16151B] object-contain shadow-sm"
        />
        <CaptionOverlay cue={captionCues.find((cue) => currentTimeSec * 1000 >= cue.start && currentTimeSec * 1000 < cue.end)} disabled={isRendering || isLoadingProject} onPause={() => videoRef.current?.pause()} onSave={onSaveCaption} onEditingChange={onCaptionEditingChange} />
        </div>
      </div>

      {/* Floating Pill Control Bar (VEED-inspired) */}
      <div className="preview-controls mt-3 flex shrink-0 flex-wrap items-center justify-center gap-2 rounded-xl border border-[#E5E4EB] bg-white px-3 py-1.5 shadow-sm">
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? "Pause video" : "Play video"}
          className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#EEE9FA] text-[#7058C7] transition hover:bg-[#E1D8F7]"
        >
          {isPlaying ? (
            <Pause className="h-3.5 w-3.5 fill-current" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current" />
          )}
        </button>

        <span className="font-mono text-xs text-[#24232B]">
          {formatTimecode(currentTimeSec)}
          <span className="text-[#777582]"> / {formatTimecode(durationSec)}</span>
        </span>

        <div className="h-4 w-px bg-[#E5E4EB]" />

        {/* Aspect ratio presets */}
        <div className="flex items-center gap-1" role="group" aria-label="Aspect ratio">
          {(["16:9", "9:16", "1:1"] as const).map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={isRendering}
              aria-pressed={ratio === preset}
              aria-label={`${preset} aspect ratio${ratio === preset ? ", current" : ", apply crop"}`}
              title={ratio === preset ? `Current aspect ratio: ${preset}` : `Apply ${preset} crop`}
              onClick={() => onSelectAspectRatio(preset)}
              className={`rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                ratio === preset
                  ? "bg-[#EEE9FA] text-[#7058C7]"
                  : "text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
              }`}
            >
              {preset}
            </button>
          ))}
        </div>

        <div className="h-4 w-px bg-[#E5E4EB]" />

        {/* Volume controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleMuteToggle}
            disabled={!metadata.hasAudio}
            aria-label={isMuted ? "Unmute" : "Mute"}
            className="rounded-md p-1 text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B] disabled:opacity-35"
          >
            {isMuted || !metadata.hasAudio || volume === 0 ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </button>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={isMuted ? 0 : volume}
            disabled={!metadata.hasAudio}
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
            aria-label="Playback volume"
            className="h-1 w-16 accent-[#7058C7] disabled:opacity-35"
          />
        </div>

        <button
          type="button"
          onClick={handleFullscreen}
          aria-label="Toggle fullscreen"
          className="rounded-md p-1 text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
        >
          <Maximize className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
