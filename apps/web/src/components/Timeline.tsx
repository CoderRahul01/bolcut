"use client";

import type { ProjectRevision } from "@bolcut/shared";
import { Film, Pause, Play, SkipBack, SkipForward, Volume2 } from "lucide-react";
import { useCallback, useRef } from "react";
import { formatTimecode } from "@/lib/format";

interface TimelineProps {
  activeRevision: ProjectRevision | null;
  currentTimeSec: number;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSeekTo: (timeSec: number) => void;
}

export function Timeline({
  activeRevision,
  currentTimeSec,
  isPlaying,
  onTogglePlay,
  onSeekTo,
}: TimelineProps) {
  const trackAreaRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const durationSec = activeRevision?.metadata.durationSec ?? 0;
  const totalMs = Math.max(1, Math.round(durationSec * 1000));
  const hasAudio = Boolean(activeRevision?.metadata.hasAudio);
  const segments = activeRevision?.timelineMap ?? [];

  const seekFromClientX = useCallback(
    (clientX: number) => {
      if (!trackAreaRef.current || durationSec <= 0) return;
      const rect = trackAreaRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      onSeekTo(ratio * durationSec);
    },
    [durationSec, onSeekTo],
  );

  const progressPct =
    durationSec > 0
      ? Math.min(100, Math.max(0, (currentTimeSec / durationSec) * 100))
      : 0;

  // Compute readable tick marks based on duration
  const tickCount = durationSec > 0 ? Math.min(10, Math.max(4, Math.ceil(durationSec / 2))) : 5;
  const ticks = Array.from({ length: tickCount + 1 }, (_, idx) => {
    const pct = (idx / tickCount) * 100;
    const sec = (idx / tickCount) * durationSec;
    return { pct, label: `${sec.toFixed(durationSec < 10 ? 1 : 0)}s` };
  });

  return (
    <section
      aria-label="Synchronized project timeline"
      className="studio-timeline flex h-[152px] shrink-0 flex-col border-t border-[#E5E4EB] bg-white"
    >
      {/* Timeline Control Header */}
      <div className="timeline-header flex h-9 shrink-0 items-center justify-between border-b border-[#E5E4EB] px-4">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-semibold text-[#24232B]">Timeline</span>
          {activeRevision && (
            <span className="rounded-md bg-[#F1F2F7] px-2 py-0.5 font-mono text-[11px] text-[#777582]">
              Rev #{activeRevision.revisionNumber} · {segments.length}{" "}
              {segments.length === 1 ? "segment" : "segments"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!activeRevision}
            onClick={() => onSeekTo(Math.max(0, currentTimeSec - 1))}
            title="Step back 1 second"
            aria-label="Step back 1 second"
            className="rounded-md p-1 text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B] disabled:opacity-35"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={!activeRevision}
            onClick={onTogglePlay}
            aria-label={isPlaying ? "Pause timeline" : "Play timeline"}
            className="flex h-6 w-6 items-center justify-center rounded-md bg-[#EEE9FA] text-[#7058C7] hover:bg-[#E1D8F7] disabled:opacity-35"
          >
            {isPlaying ? (
              <Pause className="h-3 w-3 fill-current" />
            ) : (
              <Play className="h-3 w-3 fill-current" />
            )}
          </button>

          <button
            type="button"
            disabled={!activeRevision}
            onClick={() => onSeekTo(Math.min(durationSec, currentTimeSec + 1))}
            title="Step forward 1 second"
            aria-label="Step forward 1 second"
            className="rounded-md p-1 text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B] disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>

          <span className="ml-1 font-mono text-xs text-[#24232B]">
            {formatTimecode(currentTimeSec)}{" "}
            <span className="text-[#777582]">/ {formatTimecode(durationSec)}</span>
          </span>
        </div>

        <div className="hidden items-center gap-2 text-[11px] text-[#777582] sm:flex">
          {activeRevision && (
            <span>
              {activeRevision.metadata.width}×{activeRevision.metadata.height}
              {activeRevision.metadata.fps ? ` · ${activeRevision.metadata.fps}fps` : ""}
            </span>
          )}
        </div>
      </div>

      {/* Ruler + Tracks */}
      <div className="flex min-h-0 flex-1">
        {/* Track Labels */}
        <div className="flex w-24 shrink-0 flex-col border-r border-[#E5E4EB] bg-[#F8F9FC] text-[11px] font-medium text-[#777582]">
          <div className="h-6 border-b border-[#E5E4EB] px-3 leading-6">Time</div>
          <div className="flex flex-1 items-center gap-1.5 border-b border-[#E5E4EB] px-3">
            <Film className="h-3 w-3 text-[#7058C7]" />
            <span>Video</span>
          </div>
          <div className="flex h-9 items-center gap-1.5 px-3">
            <Volume2 className="h-3 w-3 text-[#3B875B]" />
            <span>Audio</span>
          </div>
        </div>

        {/* Interactive Scrubber Area */}
        <div
          ref={trackAreaRef}
          role="slider"
          tabIndex={activeRevision ? 0 : -1}
          aria-label="Seek video timeline"
          aria-valuemin={0}
          aria-valuemax={durationSec}
          aria-valuenow={Math.min(currentTimeSec, durationSec)}
          aria-valuetext={`${formatTimecode(currentTimeSec)} of ${formatTimecode(durationSec)}`}
          onKeyDown={(e) => {
            if (!activeRevision) return;
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              onSeekTo(Math.min(durationSec, Math.max(0, currentTimeSec + (e.key === "ArrowRight" ? 1 : -1))));
            } else if (e.key === "Home" || e.key === "End") {
              e.preventDefault();
              onSeekTo(e.key === "Home" ? 0 : durationSec);
            }
          }}
          onPointerDown={(e) => {
            if (!activeRevision) return;
            draggingRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            seekFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            seekFromClientX(e.clientX);
          }}
          onPointerCancel={() => { draggingRef.current = false; }}
          onPointerUp={(e) => {
            if (draggingRef.current) {
              draggingRef.current = false;
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          className={`relative flex flex-1 select-none flex-col overflow-hidden bg-white ${
            activeRevision ? "cursor-pointer" : "cursor-default"
          }`}
        >
          {/* Timestamp Ruler */}
          <div className="relative h-6 shrink-0 border-b border-[#E5E4EB] bg-[#F8F9FC]">
            {activeRevision &&
              ticks.map((tick, idx) => (
                <div
                  key={idx}
                  style={{ left: `${tick.pct}%` }}
                  className="absolute top-0 flex h-full -translate-x-1/2 flex-col items-center justify-end pb-0.5 first:translate-x-0 last:-translate-x-full"
                >
                  <span className="px-1 font-mono text-[10px] text-[#777582]">
                    {tick.label}
                  </span>
                  <span className="h-1.5 w-px bg-[#D5D3DF]" />
                </div>
              ))}
          </div>

          {/* Video Track */}
          <div className="relative flex flex-1 items-center border-b border-[#E5E4EB] px-1 py-1.5">
            {activeRevision ? (
              <div className="relative h-full w-full">
                {segments.map((seg, idx) => {
                  const leftPct = (seg.outputStartMs / totalMs) * 100;
                  const widthPct = Math.max(
                    1.5,
                    ((seg.outputEndMs - seg.outputStartMs) / totalMs) * 100,
                  );
                  return (
                    <div
                      key={`${seg.sourceStartMs}-${idx}`}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={`Source ${(seg.sourceStartMs / 1000).toFixed(1)}s–${(seg.sourceEndMs / 1000).toFixed(1)}s`}
                      className="absolute inset-y-0 flex items-center overflow-hidden rounded-lg border border-[#7058C7]/35 bg-[#EEE9FA] px-2 text-[11px] font-medium text-[#24232B]"
                    >
                      <span className="truncate font-mono text-[10px] text-[#5E46B5]">
                        {(seg.sourceStartMs / 1000).toFixed(1)}s–
                        {(seg.sourceEndMs / 1000).toFixed(1)}s
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <span className="px-3 text-xs text-[#777582]">
                Upload a video to inspect timeline segments
              </span>
            )}
          </div>

          {/* Audio Track */}
          <div className="relative flex h-9 shrink-0 items-center px-1 py-1">
            {activeRevision ? (
              hasAudio ? (
                <div className="relative h-full w-full">
                  {segments.map((seg, idx) => {
                    const leftPct = (seg.outputStartMs / totalMs) * 100;
                    const widthPct = Math.max(
                      1.5,
                      ((seg.outputEndMs - seg.outputStartMs) / totalMs) * 100,
                    );
                    return (
                      <div
                        key={`audio-${seg.sourceStartMs}-${idx}`}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className="absolute inset-y-0 flex items-center overflow-hidden rounded-md border border-[#A8CEB6] bg-[#DCEADF] px-2 text-[10px] font-medium text-[#214E34]"
                      >
                        <span className="truncate">
                          Audio ·{" "}
                          {activeRevision.metadata.audioCodec?.toUpperCase() ?? "AAC"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <span className="px-3 text-[11px] italic text-[#777582]">
                  No audio track in active video
                </span>
              )
            ) : null}
          </div>

          {/* Synchronized Playhead */}
          {activeRevision && (
            <div
              style={{ left: `${progressPct}%` }}
              className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-[#7058C7]"
            >
              <div className="h-2.5 w-2.5 -translate-x-[4px] rounded-b-sm bg-[#7058C7]" />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
