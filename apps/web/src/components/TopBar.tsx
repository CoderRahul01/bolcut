"use client";

import type { HealthResponse, ProjectDetailsResponse, RenderJob } from "@bolcut/shared";
import {
  Activity,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getApiBaseUrl, getVideoMediaUrl } from "@/lib/api";

interface TopBarProps {
  projectDetails: ProjectDetailsResponse | null;
  isRendering: boolean;
  isPlanning?: boolean;
  isTranscribingVideo?: boolean;
  activeJob: RenderJob | null;
  exportJob: RenderJob | null;
  health: HealthResponse | null;
  healthError: string | null;
  isLoadingHealth: boolean;
  onRefreshHealth: () => void;
  onUndo: () => void;
  onExport: () => void;
  onCancelJob?: () => void;
}

export function TopBar({
  projectDetails,
  isRendering,
  isPlanning = false,
  isTranscribingVideo = false,
  activeJob,
  exportJob,
  health,
  healthError,
  isLoadingHealth,
  onRefreshHealth,
  onUndo,
  onExport,
  onCancelJob,
}: TopBarProps) {
  const [diagOpen, setDiagOpen] = useState(false);
  const diagRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!diagOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (diagRef.current && !diagRef.current.contains(e.target as Node)) {
        setDiagOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [diagOpen]);

  const activeRevision = projectDetails?.activeRevision ?? null;
  const canUndo = Boolean(
    activeRevision && activeRevision.revisionNumber > 0 && !isRendering && !isPlanning,
  );
  const canExport = Boolean(projectDetails && !isRendering && !isPlanning);
  const allInfraHealthy = Boolean(
    health &&
      !healthError &&
      health.ffmpeg.available &&
      health.ffprobe.available &&
      health.storage.ok &&
      health.database.ok,
  );

  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-[#E5E4EB] bg-white px-4">
      {/* Left: Brand, Project Name, Status, Undo */}
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo.png"
            alt="BolCut"
            className="h-8 w-auto select-none object-contain"
          />
          <span className="hidden text-xs font-medium text-[#777582] xl:inline">
            Speak. Edit. Publish.
          </span>
        </div>

        <div className="h-5 w-px bg-[#E5E4EB]" />

        {projectDetails ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="max-w-[200px] truncate text-sm font-medium text-[#24232B] lg:max-w-[260px]"
              title={projectDetails.project.sourceVideo.originalFilename}
            >
              {projectDetails.project.sourceVideo.originalFilename}
            </span>

            {isRendering ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EEE9FA] px-2.5 py-0.5 text-xs font-medium text-[#7058C7]">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>
                  {activeJob?.kind === "export"
                    ? "Exporting MP4"
                    : activeJob?.progressStage || "Rendering"}
                  {typeof activeJob?.progressPct === "number" && activeJob.progressPct > 0
                    ? ` · ${activeJob.progressPct}%`
                    : "…"}
                </span>
                {activeJob && onCancelJob && (
                  <button
                    type="button"
                    onClick={onCancelJob}
                    title="Cancel active FFmpeg job"
                    className="ml-0.5 rounded-full p-0.5 text-[#7058C7] transition hover:bg-[#DDD5F5]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ) : isPlanning ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                <Loader2 className="h-3 w-3 animate-spin" />
                Planning edits…
              </span>
            ) : isTranscribingVideo ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                <Loader2 className="h-3 w-3 animate-spin" />
                Transcribing audio…
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#DCEADF] px-2.5 py-0.5 text-xs font-medium text-[#214E34]">
                <CheckCircle2 className="h-3 w-3" />
                Saved · Rev #{activeRevision?.revisionNumber ?? 0}
              </span>
            )}
          </div>
        ) : (
          <span className="text-xs text-[#777582]">No active project</span>
        )}

        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title="Undo last edit"
          className="ml-1 inline-flex items-center gap-1.5 rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#24232B] transition hover:bg-[#F1F2F7] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RotateCcw className="h-3.5 w-3.5 text-[#777582]" />
          <span className="hidden sm:inline">Undo</span>
        </button>
      </div>

      {/* Right: Optional Diagnostics Popover & Prominent Export */}
      <div className="flex items-center gap-2.5">
        <div className="relative" ref={diagRef}>
          <button
            type="button"
            onClick={() => setDiagOpen((v) => !v)}
            aria-expanded={diagOpen}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#777582] transition hover:bg-[#F1F2F7] hover:text-[#24232B]"
            title="Engine & Speech Diagnostics"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                allInfraHealthy ? "bg-[#3B875B]" : "bg-amber-500"
              }`}
            />
            <Activity className="h-3.5 w-3.5" />
            <span className="hidden md:inline">System</span>
          </button>

          {diagOpen && (
            <div className="absolute right-0 top-10 z-50 w-72 rounded-xl border border-[#E5E4EB] bg-white p-3.5 shadow-lg">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-xs font-semibold text-[#24232B]">
                  Engine Diagnostics
                </span>
                <button
                  type="button"
                  onClick={onRefreshHealth}
                  className="inline-flex items-center gap-1 rounded-md border border-[#E5E4EB] px-2 py-0.5 text-[11px] font-medium text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${isLoadingHealth ? "animate-spin" : ""}`}
                  />
                  Refresh
                </button>
              </div>
              <dl className="space-y-1.5 text-xs">
                <DiagRow
                  label="Backend API"
                  ok={Boolean(health && !healthError)}
                  value={health ? health.status : "unreachable"}
                />
                <DiagRow
                  label="FFmpeg"
                  ok={Boolean(health?.ffmpeg.available)}
                  value={health?.ffmpeg.available ? "ready" : "missing"}
                />
                <DiagRow
                  label="FFprobe"
                  ok={Boolean(health?.ffprobe.available)}
                  value={health?.ffprobe.available ? "ready" : "missing"}
                />
                <DiagRow
                  label="SQLite & Media"
                  ok={Boolean(health?.storage.ok && health?.database.ok)}
                  value={
                    health?.publicDemo?.enabled
                      ? "session-isolated"
                      : health?.storage.ok
                        ? "/data mounted"
                        : "error"
                  }
                />
                <DiagRow
                  label="Speech (Whisper)"
                  ok={Boolean(health?.speech?.reachable)}
                  value={
                    health?.speech?.reachable
                      ? `${health.speech.modelName ?? "base"} (${
                          health.speech.modelLoaded ? "loaded" : "lazy"
                        })`
                      : "offline"
                  }
                />
                <DiagRow
                  label="Intent Planner"
                  ok={true}
                  value={
                    health?.planner?.activeProvider === "openrouter"
                      ? "OpenRouter Cascade + Local"
                      : health?.planner?.activeProvider === "claude"
                        ? "Claude + Local"
                        : health?.planner?.activeProvider === "cloudflare"
                          ? "Cloudflare AI + Local"
                          : health?.planner?.activeProvider === "ollama"
                            ? "Ollama + Local"
                            : "Keyless Local"
                  }
                />
                {health?.publicDemo?.enabled && (
                  <DiagRow
                    label="Demo Limits"
                    ok={true}
                    value={`${health.publicDemo.maxUploadMb}MB · ${health.publicDemo.maxVideoDurationSec}s · ${health.publicDemo.maxRecordingSec}s mic`}
                  />
                )}
              </dl>
              <p className="mt-2.5 truncate border-t border-[#E5E4EB] pt-2 font-mono text-[10px] text-[#777582]">
                {health?.publicDemo?.enabled
                  ? "Public Demo · Same-Origin Gateway"
                  : getApiBaseUrl() || "Same-Origin Proxy"}
              </p>
            </div>
          )}
        </div>

        {exportJob?.status === "succeeded" && exportJob.exportMediaUrl && (
          <a
            href={`${getVideoMediaUrl(exportJob.exportMediaUrl)}?download=1`}
            download={exportJob.downloadFilename ?? "bolcut-export.mp4"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#BDD7C6] bg-[#DCEADF] px-3 py-1.5 text-xs font-semibold text-[#1F5132] transition hover:bg-[#CEE2D3]"
          >
            <Download className="h-3.5 w-3.5" />
            Download MP4
          </a>
        )}

        <button
          type="button"
          onClick={onExport}
          disabled={!canExport}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#7058C7] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#5E46B5] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isRendering && activeJob?.kind === "export" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          Export MP4
        </button>
      </div>
    </header>
  );
}

function DiagRow({
  label,
  ok,
  value,
}: {
  label: string;
  ok: boolean;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between rounded-md bg-[#F8F9FC] px-2.5 py-1.5">
      <span className="text-[#777582]">{label}</span>
      <span
        className={`font-medium ${ok ? "text-[#214E34]" : "text-amber-700"}`}
      >
        {value}
      </span>
    </div>
  );
}
