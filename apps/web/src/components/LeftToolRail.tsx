"use client";

import type {
  AspectFraming,
  AspectRatio,
  EditOperation,
  NoiseReductionStrength,
  ProjectDetailsResponse,
  VideoAsset,
  VideoMetadata,
} from "@bolcut/shared";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Captions,
  Download,
  Film,
  History,
  Loader2,
  Maximize2,
  PanelLeftClose,
  Scissors,
  Sparkles,
  Upload,
  Volume2,
  ZoomIn,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getVideoMediaUrl } from "@/lib/api";
import type { ProjectAiConnection, ProjectAiProvider } from "@/lib/api";
import { formatBytes, formatDurationCompact } from "@/lib/format";

export type ToolCategory = "media" | "edit" | "audio" | "captions" | "ai" | "aspect" | "revisions";

interface LeftToolRailProps {
  activeTab: ToolCategory;
  panelOpen: boolean;
  onSelectTab: (tab: ToolCategory) => void;
  onTogglePanel: () => void;
  videos: VideoAsset[];
  selectedVideo: VideoAsset | null;
  onSelectVideo: (videoId: string) => void;
  onUploadFile: (file: File) => void;
  isUploading: boolean;
  uploadError: string | null;
  uploadSuccess: string | null;
  projectDetails: ProjectDetailsResponse | null;
  activeMetadata: VideoMetadata | null;
  isRendering: boolean;
  onApplyOperations: (ops: EditOperation[], label: string) => void;
  onUndo: () => void;
  captionStatus: "ready" | "processing" | "available" | "empty" | "failed" | "loading" | "load_error";
  onTranscribeCaptions: () => void;
  onDownloadCaptions: () => void;
  includeCaptions: boolean;
  onIncludeCaptionsChange: (include: boolean) => void;
  aiConnection: ProjectAiConnection | null;
  aiConnectionError: string | null;
  isUpdatingAiConnection: boolean;
  onChangeAiConnection: (provider: ProjectAiProvider) => void;
  onReviewExternalPlan: (input: unknown) => Promise<void>;
  hasPendingProposal: boolean;
}

const RAIL_ITEMS: Array<{
  id: ToolCategory;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "media", label: "Media", icon: Film },
  { id: "edit", label: "Edit", icon: Scissors },
  { id: "audio", label: "Audio", icon: Volume2 },
  { id: "captions", label: "Captions", icon: Captions },
  { id: "ai", label: "AI", icon: Bot },
  { id: "aspect", label: "Ratio", icon: Maximize2 },
  { id: "revisions", label: "History", icon: History },
];

export function LeftToolRail({
  activeTab,
  panelOpen,
  onSelectTab,
  onTogglePanel,
  videos,
  selectedVideo,
  onSelectVideo,
  onUploadFile,
  isUploading,
  uploadError,
  uploadSuccess,
  projectDetails,
  activeMetadata,
  isRendering,
  onApplyOperations,
  onUndo,
  captionStatus,
  onTranscribeCaptions,
  onDownloadCaptions,
  includeCaptions,
  onIncludeCaptionsChange,
  aiConnection,
  aiConnectionError,
  isUpdatingAiConnection,
  onChangeAiConnection,
  onReviewExternalPlan,
  hasPendingProposal,
}: LeftToolRailProps) {
  const [dragActive, setDragActive] = useState(false);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [selectedAiProvider, setSelectedAiProvider] = useState<Exclude<ProjectAiProvider, "local">>("openrouter-free");
  const [externalPlanText, setExternalPlanText] = useState("");
  const [briefCopyStatus, setBriefCopyStatus] = useState("");
  const [externalPlanError, setExternalPlanError] = useState<string | null>(null);
  const [externalPlanLoading, setExternalPlanLoading] = useState(false);
  const [aiView, setAiView] = useState<"connect" | "import">("connect");
  useEffect(() => { setConsentConfirmed(false); setSelectedAiProvider("openrouter-free"); setExternalPlanText(""); setExternalPlanError(null); }, [projectDetails?.project.id]);

  // Contextual Edit form state
  const [trimStartSec, setTrimStartSec] = useState("2");
  const [trimEndSec, setTrimEndSec] = useState("2");
  const [cutStartSec, setCutStartSec] = useState("2");
  const [cutEndSec, setCutEndSec] = useState("4");
  const [zoomStartSec, setZoomStartSec] = useState("1");
  const [zoomEndSec, setZoomEndSec] = useState("3");
  const [zoomScale, setZoomScale] = useState("1.35");
  const [smoothZoom, setSmoothZoom] = useState(true);

  // Audio state
  const [noiseStrength, setNoiseStrength] =
    useState<NoiseReductionStrength>("medium");

  // Aspect framing state
  const [framing, setFraming] = useState<AspectFraming>("crop");

  const hasProject = Boolean(projectDetails && activeMetadata);
  const canEdit = hasProject && !isRendering;
  const hasAudio = Boolean(activeMetadata?.hasAudio);

  function handleDrop(e: React.DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  }

  function currentRatio(): AspectRatio | null {
    if (!activeMetadata) return null;
    const { width, height } = activeMetadata;
    if (width === height) return "1:1";
    return height > width ? "9:16" : "16:9";
  }

  return (
    <div className="studio-tools flex shrink-0">
      {/* Vertical Icon Rail */}
      <nav
        aria-label="Editing tools"
        className="studio-rail flex w-[64px] flex-col items-center gap-1 border-r border-[#E5E4EB] bg-white py-3"
      >
        {RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = panelOpen && activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (activeTab === item.id && panelOpen) {
                  onTogglePanel();
                } else {
                  onSelectTab(item.id);
                }
              }}
              className={`flex w-12 flex-col items-center gap-1 rounded-xl py-2 text-[11px] font-medium transition ${
                isActive
                  ? "bg-[#EEE9FA] text-[#7058C7]"
                  : "text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Contextual Drawer */}
      {panelOpen && (
        <aside className="studio-drawer flex w-[276px] flex-col border-r border-[#E5E4EB] bg-white xl:w-[296px]">
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-[#E5E4EB] px-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#777582]">
              {RAIL_ITEMS.find((i) => i.id === activeTab)?.label}
            </h2>
            <button
              type="button"
              onClick={onTogglePanel}
              className="rounded-md p-1 text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
              title="Collapse panel"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {activeTab === "ai" && (
              <section aria-label="AI connection" className="space-y-4">
                <div><p className="text-sm font-semibold text-[#24232B]">Your editing assistant</p><p className="mt-2 text-xs leading-relaxed text-[#625b6b]">Choose how to bring an AI into your workflow. You review each suggestion.</p></div>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#f3eff8] p-1" aria-label="AI workflow"><button type="button" aria-pressed={aiView === "connect"} onClick={() => setAiView("connect")} className={`rounded-lg px-2 py-2 text-xs font-semibold ${aiView === "connect" ? "bg-white text-[#503d75] shadow-sm" : "text-[#71687e]"}`}>Connect AI</button><button type="button" aria-pressed={aiView === "import"} onClick={() => setAiView("import")} className={`rounded-lg px-2 py-2 text-xs font-semibold ${aiView === "import" ? "bg-white text-[#503d75] shadow-sm" : "text-[#71687e]"}`}>Import a plan</button></div>
                {aiView === "connect" && <>
                {aiConnectionError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-700">{aiConnectionError}</p>}
                {!hasProject ? <p className="text-xs text-[#777582]">Open a video to choose an assistant.</p> : !aiConnection ? <p role="status" className="text-xs text-[#777582]">{aiConnectionError ? "Reopen the project to retry." : "Loading connection…"}</p> : <>
                  <div className="rounded-xl border border-[#e6dff0] bg-[#faf8fd] p-3"><p className="text-xs font-semibold text-[#31283d]">{aiConnection.provider === "local" ? "Local planner active" : `${aiConnection.provider === "claude" ? "Claude" : aiConnection.provider === "nemotron-free" ? "Nemotron 3 Ultra" : "OpenRouter Free"} ${(aiConnection.provider === "claude" ? aiConnection.claudeAvailable : aiConnection.openrouterAvailable) ? "connected" : "unavailable"}`}</p><p className="mt-1 text-xs leading-relaxed text-[#6d6477]">{aiConnection.provider === "local" ? "Instructions stay with this BolCut server." : "Eligible requests may use this connection. If unavailable, BolCut uses its local planner."}</p></div>
                  {aiConnection.provider !== "local" ? <button type="button" disabled={isRendering || isUpdatingAiConnection} onClick={() => { setConsentConfirmed(false); onChangeAiConnection("local"); }} className="w-full rounded-lg border border-[#d6cce5] px-3 py-2.5 text-xs font-semibold text-[#514064] hover:bg-[#f5f0fa] disabled:opacity-50">Disconnect and use local</button> : <>
                    <div><label htmlFor="ai-provider-choice" className="text-xs font-semibold text-[#31283d]">Connect an AI</label><select id="ai-provider-choice" value={selectedAiProvider} disabled={isRendering || isUpdatingAiConnection} onChange={(event) => { setSelectedAiProvider(event.target.value as Exclude<ProjectAiProvider, "local">); setConsentConfirmed(false); }} className="mt-2 w-full rounded-lg border border-[#d6cce5] bg-white px-3 py-2 text-xs text-[#31283d]"><option value="openrouter-free">OpenRouter · free router</option><option value="nemotron-free">OpenRouter · Nemotron 3 Ultra (free)</option><option value="claude">Anthropic · Claude</option></select></div>
                    <p className="text-xs leading-relaxed text-[#625b6b]">Eligible requests send your instruction, recent commands, video metadata and transcript excerpts to {selectedAiProvider === "claude" ? "Anthropic" : "OpenRouter and its selected model provider"}. Video and audio files are not sent to the planner. {selectedAiProvider === "claude" ? "Claude API use may cost money." : "Free model availability and rate limits can change; providers may retain or use submitted content."}</p>
                    {selectedAiProvider === "nemotron-free" && <p className="text-xs leading-relaxed text-[#625b6b]">NVIDIA advises against submitting confidential or personal data to its free endpoint. <a className="underline" href="https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b%3Afree" target="_blank" rel="noreferrer">Read the model’s data notice</a>.</p>}
                    {!(selectedAiProvider === "claude" ? aiConnection.claudeAvailable : aiConnection.openrouterAvailable) ? <p className="rounded-lg bg-[#f4f1f7] p-3 text-xs leading-relaxed text-[#6d6477]">Unavailable on this server. The operator can configure {selectedAiProvider === "claude" ? "ANTHROPIC_API_KEY" : "OPENROUTER_API_KEY"} and enable external planning. The local planner remains available.</p> : <><label className="flex items-start gap-2 text-xs leading-relaxed text-[#51475b]"><input type="checkbox" checked={consentConfirmed} disabled={isRendering || isUpdatingAiConnection} onChange={(event) => setConsentConfirmed(event.target.checked)} className="mt-0.5 accent-[#7058C7]" /><span>I agree to share this project’s planning context with {selectedAiProvider === "claude" ? "Anthropic" : "OpenRouter and its model provider"}.</span></label><button type="button" disabled={!consentConfirmed || isRendering || isUpdatingAiConnection} onClick={() => onChangeAiConnection(selectedAiProvider)} className="w-full rounded-lg bg-[#7058C7] px-3 py-2.5 text-xs font-semibold text-white hover:bg-[#5E46B5] disabled:opacity-50">{isUpdatingAiConnection ? "Connecting…" : "Connect for this project"}</button></>}
                  </>}
                </>}
                </>}
                {aiView === "import" && hasProject && <div className="rounded-xl border border-[#e6dff0] bg-white p-3"><p className="text-xs font-semibold text-[#31283d]">Import a plan from another AI</p><p className="mt-2 text-xs leading-relaxed text-[#625b6b]">Paste typed editing operations from an external tool. BolCut checks the plan and opens it for your review; it does not send your video to that tool.</p><p className="mt-2 text-[11px] text-[#777582]">Current revision: <strong>{projectDetails?.activeRevision.revisionNumber}</strong>. Use millisecond timestamps on this revision.</p><button type="button" className="mt-3 w-full rounded-lg border border-[#bcaadd] px-3 py-2.5 text-xs font-semibold text-[#514064]" onClick={async () => {
                    const revision = projectDetails?.activeRevision.revisionNumber ?? 0;
                    const brief = `Help me edit a video in BolCut. Return only JSON with baseRevisionNumber ${revision}, explanation and operations. Use integer milliseconds on the current revision. Supported operations: cut_segment {startMs,endMs}, trim_start or trim_end {durationMs}, normalize_audio {targetLufs}, reduce_noise {strength: light, medium, strong}, zoom {startMs,endMs,scale}, set_aspect_ratio {aspectRatio: 16:9, 9:16, 1:1; framing: crop or pad}. Use explicit cuts. Ask for footage or timings when needed and do not invent timestamps. I will review the result in BolCut.`;
                    try {
                      await navigator.clipboard.writeText(brief);
                      setBriefCopyStatus("Copied. Paste the instructions into your AI assistant.");
                    } catch {
                      setBriefCopyStatus("Copy failed. Check your browser clipboard permissions.");
                    }
                  }}>Copy instructions for your AI</button><p role="status" className="mt-1 text-xs text-[#625b6b]">{briefCopyStatus}</p><label htmlFor="external-edit-plan" className="mt-3 block text-xs font-semibold text-[#51475b]">Edit plan JSON</label><textarea id="external-edit-plan" value={externalPlanText} maxLength={30000} onChange={(event) => { setExternalPlanText(event.target.value); setExternalPlanError(null); }} placeholder={`{"baseRevisionNumber":${projectDetails?.activeRevision.revisionNumber ?? 0},"operations":[{"type":"cut_segment","startMs":1000,"endMs":1500}]}`} className="mt-2 min-h-28 w-full resize-y rounded-lg border border-[#d6cce5] px-3 py-2 font-mono text-[11px] text-[#31283d] focus:outline focus:outline-2 focus:outline-[#7058C7]" />{externalPlanError && <p role="alert" className="mt-2 text-xs text-red-700">{externalPlanError}</p>}{hasPendingProposal && <p className="mt-2 text-xs text-[#625b6b]">Finish or cancel the current proposal first.</p>}<button type="button" disabled={!externalPlanText.trim() || isRendering || isUpdatingAiConnection || externalPlanLoading || hasPendingProposal} onClick={async () => { try { setExternalPlanLoading(true); setExternalPlanError(null); let input: unknown; try { input = JSON.parse(externalPlanText); } catch { throw new Error("Enter valid JSON for the edit plan."); } await onReviewExternalPlan(input); setExternalPlanText(""); } catch (error) { setExternalPlanError(error instanceof Error ? error.message : "Could not review this plan."); } finally { setExternalPlanLoading(false); } }} className="mt-3 w-full rounded-lg border border-[#bcaadd] px-3 py-2.5 text-xs font-semibold text-[#514064] hover:bg-[#f5f0fa] disabled:opacity-50">{externalPlanLoading ? "Checking plan…" : "Review external plan"}</button></div>}
              </section>
            )}
            {/* MEDIA TAB */}
            {activeTab === "captions" && (
              <section className="space-y-4" aria-label="Caption export">
                <div>
                  <p className="text-sm font-semibold text-[#24232B]">Captions for this edit</p>
                  <p className="mt-2 text-xs leading-relaxed text-[#625b6b]">Review and correct the words on your video. Download an editable SRT file, or choose to include captions in your MP4.</p>
                </div>
                {!hasProject || !hasAudio ? (
                  <p className="text-xs text-[#777582]">{!hasProject ? "Open a video to create captions." : "This video has no audio to transcribe."}</p>
                ) : captionStatus === "processing" ? (
                  <p role="status" className="flex items-center gap-2 text-xs text-[#625b6b]"><Loader2 className="h-4 w-4 animate-spin" /> Transcribing audio…</p>
                ) : captionStatus === "loading" ? (
                  <p role="status" className="text-xs text-[#625b6b]">Loading caption corrections…</p>
                ) : captionStatus === "load_error" ? (
                  <p role="alert" className="text-xs text-red-700">Could not load saved corrections. Reopen the project to retry.</p>
                ) : captionStatus === "available" ? (
                  <><p className="text-xs leading-relaxed text-[#625b6b]">Play or seek to a caption, then select a word on the video to correct it.</p><label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#ddd5ee] bg-[#f8f6fd] p-3 text-xs leading-relaxed text-[#40364f]"><input type="checkbox" checked={includeCaptions} disabled={isRendering} onChange={(event) => onIncludeCaptionsChange(event.target.checked)} className="mt-0.5 accent-[#7058C7]" /><span><strong className="block">Include captions in MP4</strong>Burn captions into your next video export.</span></label><button type="button" onClick={onDownloadCaptions} disabled={isRendering} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#7058C7] px-3 py-2.5 text-xs font-semibold text-white hover:bg-[#5E46B5] disabled:opacity-50"><Download className="h-4 w-4" /> Download captions (.srt)</button></>
                ) : captionStatus === "empty" ? (
                  <p className="text-xs leading-relaxed text-[#625b6b]">No timed words remain in this edit. Captions need word-level timestamps.</p>
                ) : (
                  <><button type="button" onClick={onTranscribeCaptions} disabled={isRendering} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#7058C7] px-3 py-2.5 text-xs font-semibold text-white hover:bg-[#5E46B5] disabled:opacity-50">{captionStatus === "failed" ? "Retry transcription" : "Transcribe video"}</button><p className="text-xs leading-relaxed text-[#777582]">Transcription runs using the configured speech service. You can review the result before exporting.</p></>
                )}
              </section>
            )}
            {activeTab === "media" && (
              <div className="space-y-4">
                <label
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={handleDrop}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-5 text-center transition ${
                    dragActive
                      ? "border-[#7058C7] bg-[#EEE9FA]/60"
                      : "border-[#D5D3DF] bg-[#F8F9FC] hover:border-[#7058C7] hover:bg-[#EEE9FA]/30"
                  }`}
                >
                  {isUploading ? (
                    <>
                      <Loader2 className="mb-2 h-6 w-6 animate-spin text-[#7058C7]" />
                      <span className="text-xs font-medium text-[#24232B]">
                        Uploading &amp; inspecting…
                      </span>
                    </>
                  ) : (
                    <>
                      <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-[#EEE9FA] text-[#7058C7]">
                        <Upload className="h-4 w-4" />
                      </div>
                      <span className="text-xs font-semibold text-[#24232B]">
                        Drop video or click to upload
                      </span>
                      <span className="mt-1 text-[11px] text-[#777582]">
                        MP4, MOV, WebM, MKV, M4V
                      </span>
                    </>
                  )}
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

                {uploadError && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{uploadError}</span>
                  </div>
                )}

                {uploadSuccess && (
                  <div className="flex items-start gap-2 rounded-lg border border-[#BDD7C6] bg-[#DCEADF]/60 p-2.5 text-xs text-[#214E34]">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{uploadSuccess}</span>
                  </div>
                )}

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#24232B]">
                      Project Media ({videos.length})
                    </span>
                  </div>

                  {videos.length === 0 ? (
                    <p className="rounded-lg border border-[#E5E4EB] bg-[#F8F9FC] p-3 text-xs text-[#777582]">
                      Upload your first clip to begin editing with voice or timeline tools.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {videos.map((video) => {
                        const isSelected = selectedVideo?.id === video.id;
                        return (
                          <li key={video.id}>
                            <button
                              type="button"
                              onClick={() => onSelectVideo(video.id)}
                              className={`flex w-full items-center gap-2.5 rounded-xl border p-2 text-left transition ${
                                isSelected
                                  ? "border-[#7058C7] bg-[#EEE9FA]/45"
                                  : "border-[#E5E4EB] bg-white hover:bg-[#F8F9FC]"
                              }`}
                            >
                              <div className="relative h-11 w-16 shrink-0 overflow-hidden rounded-md bg-[#24232B]">
                                <video
                                  src={`${getVideoMediaUrl(video.mediaUrl)}#t=0.1`}
                                  muted
                                  playsInline
                                  preload="metadata"
                                  className="h-full w-full object-cover"
                                />
                                <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 py-px font-mono text-[9px] text-white">
                                  {formatDurationCompact(video.metadata.durationSec)}
                                </span>
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-medium text-[#24232B]">
                                  {video.originalFilename}
                                </div>
                                <div className="mt-0.5 text-[11px] text-[#777582]">
                                  {video.metadata.width}×{video.metadata.height} ·{" "}
                                  {formatBytes(video.sizeBytes)}
                                </div>
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {/* EDIT TAB (Trim, Cut, Zoom) */}
            {activeTab === "edit" && (
              <div className="space-y-4">
                {!hasProject && <NoVideoHint />}

                <div className="rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] p-3">
                  <div className="mb-2 text-xs font-semibold text-[#24232B]">
                    Trim Start / End
                  </div>
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <label className="flex-1 text-[11px] text-[#777582]">
                        Start (sec)
                        <input
                          type="number"
                          min="0.2"
                          step="0.5"
                          value={trimStartSec}
                          onChange={(e) => setTrimStartSec(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-1.5 text-xs text-[#24232B] focus:border-[#7058C7] focus:outline-none"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => {
                          const ms = Math.round(Number(trimStartSec) * 1000);
                          if (ms > 0) {
                            onApplyOperations(
                              [{ type: "trim_start", durationMs: ms }],
                              `Trim first ${trimStartSec}s`,
                            );
                          }
                        }}
                        className="mt-4 rounded-lg border border-[#E5E4EB] bg-white px-3 py-1.5 text-xs font-medium text-[#24232B] hover:border-[#7058C7] hover:bg-[#EEE9FA]/40 disabled:opacity-40"
                      >
                        Trim Start
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <label className="flex-1 text-[11px] text-[#777582]">
                        End (sec)
                        <input
                          type="number"
                          min="0.2"
                          step="0.5"
                          value={trimEndSec}
                          onChange={(e) => setTrimEndSec(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-1.5 text-xs text-[#24232B] focus:border-[#7058C7] focus:outline-none"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => {
                          const ms = Math.round(Number(trimEndSec) * 1000);
                          if (ms > 0) {
                            onApplyOperations(
                              [{ type: "trim_end", durationMs: ms }],
                              `Trim last ${trimEndSec}s`,
                            );
                          }
                        }}
                        className="mt-4 rounded-lg border border-[#E5E4EB] bg-white px-3 py-1.5 text-xs font-medium text-[#24232B] hover:border-[#7058C7] hover:bg-[#EEE9FA]/40 disabled:opacity-40"
                      >
                        Trim End
                      </button>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] p-3">
                  <div className="mb-2 text-xs font-semibold text-[#24232B]">
                    Cut Segment
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-[#777582]">
                      From (sec)
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        value={cutStartSec}
                        onChange={(e) => setCutStartSec(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-1.5 text-xs text-[#24232B] focus:border-[#7058C7] focus:outline-none"
                      />
                    </label>
                    <label className="text-[11px] text-[#777582]">
                      To (sec)
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={cutEndSec}
                        onChange={(e) => setCutEndSec(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-1.5 text-xs text-[#24232B] focus:border-[#7058C7] focus:outline-none"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={() => {
                      const startMs = Math.round(Number(cutStartSec) * 1000);
                      const endMs = Math.round(Number(cutEndSec) * 1000);
                      onApplyOperations(
                        [{ type: "cut_segment", startMs, endMs }],
                        `Cut ${cutStartSec}s to ${cutEndSec}s`,
                      );
                    }}
                    className="mt-2.5 w-full rounded-lg bg-[#7058C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5E46B5] disabled:opacity-40"
                  >
                    Cut Segment
                  </button>
                </div>

                <div className="rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[#24232B]">
                    <ZoomIn className="h-3.5 w-3.5 text-[#7058C7]" />
                    Zoom Segment
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="text-[11px] text-[#777582]">
                      Start (s)
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        value={zoomStartSec}
                        onChange={(e) => setZoomStartSec(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#E5E4EB] bg-white px-2 py-1.5 text-xs text-[#24232B] focus:border-[#7058C7] focus:outline-none"
                      />
                    </label>
                    <label className="text-[11px] text-[#777582]">
                      End (s)
                      <input
                        type="number"
                        min="0.5"
                        step="0.5"
                        value={zoomEndSec}
                        onChange={(e) => setZoomEndSec(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#E5E4EB] bg-white px-2 py-1.5 text-xs text-[#24232B] focus:border-[#7058C7] focus:outline-none"
                      />
                    </label>
                    <label className="text-[11px] text-[#777582]">
                      Scale
                      <input
                        type="number"
                        min="1.1"
                        max="3"
                        step="0.1"
                        value={zoomScale}
                        onChange={(e) => setZoomScale(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#E5E4EB] bg-white px-2 py-1.5 text-xs text-[#24232B] focus:border-[#7058C7] focus:outline-none"
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[#51475b]"><input type="checkbox" checked={smoothZoom} onChange={(event) => setSmoothZoom(event.target.checked)} /> Smooth zoom in and out</label>
                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={() => {
                      const startMs = Math.round(Number(zoomStartSec) * 1000);
                      const endMs = Math.round(Number(zoomEndSec) * 1000);
                      const scale = Number(zoomScale) || 1.25;
                      onApplyOperations(
                        [{ type: "zoom", startMs, endMs, scale, animation: smoothZoom ? "smooth" : "instant" }],
                        `Zoom ${scale}x (${zoomStartSec}s–${zoomEndSec}s)`,
                      );
                    }}
                    className="mt-2.5 w-full rounded-lg border border-[#E5E4EB] bg-white px-3 py-1.5 text-xs font-medium text-[#24232B] hover:border-[#7058C7] hover:bg-[#EEE9FA]/40 disabled:opacity-40"
                  >
                    Apply Zoom
                  </button>
                </div>
              </div>
            )}

            {/* AUDIO TAB */}
            {activeTab === "audio" && (
              <div className="space-y-3">
                {!hasProject ? (
                  <NoVideoHint />
                ) : !hasAudio ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                    The active video has no audio track, so audio cleanup tools are disabled.
                  </div>
                ) : null}

                <ActionCard
                  title="Enhance Voice Clarity"
                  description="Balance loudness to broadcast -16 LUFS."
                  icon={<Sparkles className="h-4 w-4 text-[#7058C7]" />}
                  disabled={!canEdit || !hasAudio}
                  onClick={() =>
                    onApplyOperations(
                      [{ type: "normalize_audio", targetLufs: -16 }],
                      "Meri voice clear karo",
                    )
                  }
                />

                <div className="rounded-xl border border-[#E5E4EB] bg-white p-3">
                  <div className="text-xs font-semibold text-[#24232B]">
                    Reduce Background Noise
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#777582]">
                    Filter room hum and steady hiss via FFmpeg afftdn.
                  </p>
                  <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                    {(["light", "medium", "strong"] as const).map((level) => (
                      <button
                        key={level}
                        type="button"
                        onClick={() => setNoiseStrength(level)}
                        className={`rounded-md border px-2 py-1 text-[11px] font-medium capitalize transition ${
                          noiseStrength === level
                            ? "border-[#7058C7] bg-[#EEE9FA] text-[#7058C7]"
                            : "border-[#E5E4EB] bg-[#F8F9FC] text-[#777582] hover:text-[#24232B]"
                        }`}
                      >
                        {level}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={!canEdit || !hasAudio}
                    onClick={() =>
                      onApplyOperations(
                        [{ type: "reduce_noise", strength: noiseStrength }],
                        `Reduce noise (${noiseStrength})`,
                      )
                    }
                    className="mt-2.5 w-full rounded-lg border border-[#E5E4EB] bg-[#F8F9FC] py-1.5 text-xs font-medium text-[#24232B] hover:border-[#7058C7] hover:bg-[#EEE9FA]/40 disabled:opacity-40"
                  >
                    Apply Denoise
                  </button>
                </div>

                <ActionCard
                  title="Remove Silences"
                  description="Find quiet pauses for review before cutting."
                  icon={<Scissors className="h-4 w-4 text-[#7058C7]" />}
                  disabled={!canEdit || !hasAudio}
                  onClick={() =>
                    onApplyOperations(
                      [
                        {
                          type: "remove_silence",
                          silenceThresholdDb: -35,
                          minSilenceMs: 600,
                          paddingMs: 120,
                        },
                      ],
                      "Remove unnecessary pauses",
                    )
                  }
                />
              </div>
            )}

            {/* ASPECT RATIO TAB */}
            {activeTab === "aspect" && (
              <div className="space-y-4">
                {!hasProject && <NoVideoHint />}

                <div>
                  <span className="text-xs font-semibold text-[#24232B]">
                    Framing Mode
                  </span>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: "crop", label: "Crop to Fill" },
                        { id: "pad", label: "Pad to Fit" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setFraming(opt.id)}
                        className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                          framing === opt.id
                            ? "border-[#7058C7] bg-[#EEE9FA] text-[#7058C7]"
                            : "border-[#E5E4EB] bg-white text-[#777582] hover:text-[#24232B]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  {(
                    [
                      {
                        ratio: "9:16",
                        name: "Instagram Reel / Shorts",
                        dims: "720 × 1280",
                      },
                      {
                        ratio: "16:9",
                        name: "YouTube Widescreen",
                        dims: "1280 × 720",
                      },
                      {
                        ratio: "1:1",
                        name: "Square Feed Post",
                        dims: "720 × 720",
                      },
                    ] as const
                  ).map((preset) => {
                    const active = currentRatio() === preset.ratio;
                    return (
                      <button
                        key={preset.ratio}
                        type="button"
                        disabled={!canEdit}
                        onClick={() =>
                          onApplyOperations(
                            [
                              {
                                type: "set_aspect_ratio",
                                aspectRatio: preset.ratio,
                                framing,
                              },
                            ],
                            `Set aspect ratio ${preset.ratio}`,
                          )
                        }
                        className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition disabled:opacity-40 ${
                          active
                            ? "border-[#7058C7] bg-[#EEE9FA]/50"
                            : "border-[#E5E4EB] bg-white hover:border-[#7058C7]/60 hover:bg-[#F8F9FC]"
                        }`}
                      >
                        <div>
                          <div className="text-xs font-semibold text-[#24232B]">
                            {preset.ratio} · {preset.name}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#777582]">
                            Output {preset.dims}
                          </div>
                        </div>
                        {active && (
                          <span className="rounded-full bg-[#EEE9FA] px-2 py-0.5 text-[10px] font-semibold text-[#7058C7]">
                            Active
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* REVISIONS TAB */}
            {activeTab === "revisions" && (
              <div className="space-y-3">
                {!projectDetails ? (
                  <NoVideoHint />
                ) : (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#24232B]">
                        Revisions ({projectDetails.revisions.length})
                      </span>
                      <button
                        type="button"
                        disabled={
                          projectDetails.activeRevision.revisionNumber === 0 ||
                          isRendering
                        }
                        onClick={onUndo}
                        className="text-xs font-medium text-[#7058C7] hover:underline disabled:opacity-40"
                      >
                        Undo active
                      </button>
                    </div>
                    <ul className="space-y-2">
                      {[...projectDetails.revisions].reverse().map((rev) => {
                        const isActive =
                          rev.revisionNumber ===
                          projectDetails.project.activeRevisionNumber;
                        return (
                          <li
                            key={rev.id}
                            className={`rounded-xl border p-3 text-xs ${
                              isActive
                                ? "border-[#7058C7] bg-[#EEE9FA]/45"
                                : "border-[#E5E4EB] bg-[#F8F9FC]"
                            }`}
                          >
                            <div className="flex items-center justify-between font-medium">
                              <span className="text-[#24232B]">
                                Rev #{rev.revisionNumber}
                                {isActive ? " (Active)" : ""}
                              </span>
                              <span className="font-mono text-[11px] text-[#777582]">
                                {formatDurationCompact(rev.metadata.durationSec)} ·{" "}
                                {rev.metadata.width}×{rev.metadata.height}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-[#24232B]">
                              {rev.summary}
                            </p>
                            {rev.commandText && (
                              <p className="mt-0.5 truncate text-[11px] italic text-[#777582]">
                                &ldquo;{rev.commandText}&rdquo;
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

function NoVideoHint() {
  return (
    <div className="rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] p-3 text-xs text-[#777582]">
      Upload or select a video in the Media tab to enable editing controls.
    </div>
  );
}

function ActionCard({
  title,
  description,
  icon,
  disabled,
  onClick,
}: {
  title: string;
  description: string;
  icon: React.ReactNode;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-start gap-3 rounded-xl border border-[#E5E4EB] bg-white p-3 text-left transition hover:border-[#7058C7] hover:bg-[#EEE9FA]/30 disabled:cursor-not-allowed disabled:opacity-45"
    >
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EEE9FA]">
        {icon}
      </div>
      <div>
        <div className="text-xs font-semibold text-[#24232B]">{title}</div>
        <div className="mt-0.5 text-[11px] text-[#777582]">{description}</div>
      </div>
    </button>
  );
}
