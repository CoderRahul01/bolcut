"use client";

import type { AspectRatio, VideoMetadata } from "@bolcut/shared";
import {
  AlertCircle,
  Film,
  Loader2,
  Maximize,
  Pause,
  Play,
  Upload,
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
    const el = videoRef.current ?? stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (el.requestFullscreen) {
      void el.requestFullscreen();
    }
  }

  if (!mediaSrc || !metadata) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[#F8F9FC] p-6">
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const file = e.dataTransfer.files?.[0];
            if (file) onUploadFile(file);
          }}
          className={`flex w-full max-w-md cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed bg-white px-8 py-12 text-center shadow-sm transition ${
            dragActive
              ? "border-[#7058C7] bg-[#EEE9FA]/40"
              : "border-[#D5D3DF] hover:border-[#7058C7]"
          }`}
        >
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#EEE9FA] text-[#7058C7]">
            {isUploading ? (
              <Loader2 className="h-6 w-6 animate-spin" />
            ) : (
              <Film className="h-6 w-6" />
            )}
          </div>
          <h2 className="text-sm font-semibold text-[#24232B]">
            {isUploading
              ? "Uploading & inspecting media…"
              : "Upload a video to start editing"}
          </h2>
          <p className="mt-1.5 text-xs text-[#777582]">
            Drag and drop an MP4, MOV, WebM, or MKV file here, or click to browse.
          </p>
          <span className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#7058C7] px-4 py-2 text-xs font-semibold text-white">
            <Upload className="h-3.5 w-3.5" />
            Choose Video
          </span>
          <input
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v"
            className="hidden"
            disabled={isUploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) onUploadFile(file);
            }}
          />
        </label>
      </div>
    );
  }

  const ratio = activeAspectRatio();

  return (
    <div
      ref={stageRef}
      className="relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-[#F8F9FC] px-6 py-4"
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
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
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
          className="max-h-full max-w-full cursor-pointer rounded-xl border border-[#E5E4EB] bg-[#16151B] object-contain shadow-sm"
        />
      </div>

      {/* Floating Pill Control Bar (VEED-inspired) */}
      <div className="mt-3 flex shrink-0 flex-wrap items-center justify-center gap-2 rounded-xl border border-[#E5E4EB] bg-white px-3 py-1.5 shadow-sm">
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
