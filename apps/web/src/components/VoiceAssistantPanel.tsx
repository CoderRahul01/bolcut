"use client";

import type {
  CommandPlanResult,
  PlannerMode,
  TranscriptResponse,
  VideoTranscript,
} from "@bolcut/shared";
import {
  AlertCircle,
  Check,
  FileText,
  HelpCircle,
  Loader2,
  Mic,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { formatDurationCompact, formatTimerSeconds } from "@/lib/format";

export type VoiceInteractionState =
  | "ready"
  | "listening"
  | "transcribing"
  | "awaiting_confirmation"
  | "planning"
  | "rendering"
  | "clarification_required"
  | "completed"
  | "failed";

export interface AssistantHistoryEntry {
  id: string;
  userText: string;
  status: "completed" | "clarification" | "failed";
  bullets?: string[];
  message?: string;
  revisionNumber?: number;
  timestamp: string;
}

export interface PendingProposal {
  commandText: string;
  plan: CommandPlanResult;
}

interface VoiceAssistantPanelProps {
  hasProject: boolean;
  hasAudio: boolean;
  plannerMode?: PlannerMode;
  videoTranscript: VideoTranscript | null;
  isTranscribingVideo: boolean;
  interactionState: VoiceInteractionState;
  recordingSeconds: number;
  maxRecordingSec?: number | null;
  commandText: string;
  onCommandTextChange: (value: string) => void;
  transcriptMeta: TranscriptResponse | null;
  micError: string | null;
  history: AssistantHistoryEntry[];
  pendingProposal: PendingProposal | null;
  spokenFeedbackEnabled: boolean;
  onToggleSpokenFeedback: () => void;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onSubmitCommand: () => void;
  onConfirmProposal: () => void;
  onRemoveProposalCut: (cutIndex: number) => void;
  onCancelProposal: () => void;
  onClearCommand: () => void;
  onPickSuggestion: (text: string) => void;
  onTranscribeVideo: () => void;
}

const SUGGESTED_COMMANDS = [
  "Starting ke 5 seconds hata do.",
  "Meri voice clear karo.",
  "Remove unnecessary pauses and filler words.",
  "Make this an Instagram Reel.",
];

const STATE_BADGE_MAP: Record<
  VoiceInteractionState,
  { label: string; className: string }
> = {
  ready: {
    label: "Ready",
    className: "bg-[#F1F2F7] text-[#777582]",
  },
  listening: {
    label: "Listening",
    className: "bg-red-50 text-red-700 border border-red-200",
  },
  transcribing: {
    label: "Transcribing",
    className: "bg-[#EEE9FA] text-[#7058C7]",
  },
  awaiting_confirmation: {
    label: "Awaiting confirmation",
    className: "bg-[#EEE9FA] text-[#7058C7]",
  },
  planning: {
    label: "Planning",
    className: "bg-[#EEE9FA] text-[#7058C7]",
  },
  rendering: {
    label: "Rendering",
    className: "bg-[#EEE9FA] text-[#7058C7]",
  },
  clarification_required: {
    label: "Clarification required",
    className: "bg-amber-50 text-amber-800 border border-amber-200",
  },
  completed: {
    label: "Completed",
    className: "bg-[#DCEADF] text-[#214E34]",
  },
  failed: {
    label: "Failed",
    className: "bg-red-50 text-red-700 border border-red-200",
  },
};

export function VoiceAssistantPanel({
  hasProject,
  hasAudio,
  plannerMode,
  videoTranscript,
  isTranscribingVideo,
  interactionState,
  recordingSeconds,
  maxRecordingSec,
  commandText,
  onCommandTextChange,
  transcriptMeta,
  micError,
  history,
  pendingProposal,
  spokenFeedbackEnabled,
  onToggleSpokenFeedback,
  onStartRecording,
  onStopRecording,
  onSubmitCommand,
  onConfirmProposal,
  onRemoveProposalCut,
  onCancelProposal,
  onClearCommand,
  onPickSuggestion,
  onTranscribeVideo,
}: VoiceAssistantPanelProps) {
  const historyEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    historyEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history.length, pendingProposal, micError]);

  const isListening = interactionState === "listening";
  const isBusy =
    interactionState === "transcribing" ||
    interactionState === "planning" ||
    interactionState === "rendering";
  const badge = STATE_BADGE_MAP[interactionState];

  const plannerLabel =
    plannerMode?.activeProvider === "openrouter"
      ? "OpenRouter Harness + Local"
      : plannerMode?.activeProvider === "claude"
        ? "Claude + Local Planner"
        : plannerMode?.activeProvider === "cloudflare"
          ? "Cloudflare Workers AI + Local"
          : plannerMode?.activeProvider === "ollama"
            ? "Ollama + Local Planner"
            : "Keyless Local Planner";

  return (
    <aside className="flex min-h-0 w-[328px] shrink-0 flex-col border-l border-[#E5E4EB] bg-white xl:w-[368px]">
      {/* Header */}
      <div className="shrink-0 border-b border-[#E5E4EB] px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#24232B]">
            Edit with voice
          </h2>
          <div className="flex items-center gap-1.5">
            <span
              data-testid="voice-state-badge"
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}
            >
              {isListening && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-600" />
              )}
              {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
              {badge.label}
              {isListening && ` · ${formatTimerSeconds(recordingSeconds)}`}
            </span>

            <button
              type="button"
              onClick={onToggleSpokenFeedback}
              title={
                spokenFeedbackEnabled
                  ? "Spoken feedback enabled"
                  : "Spoken feedback muted"
              }
              aria-label="Toggle spoken feedback"
              className="rounded-md p-1 text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
            >
              {spokenFeedbackEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-[#7058C7]" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[#777582]">
          <span>English · Hindi · Hinglish · Wispr Flow</span>
          <span className="rounded bg-[#F1F2F7] px-1.5 py-0.5 text-[10px] font-medium text-[#777582]">
            {plannerLabel}
          </span>
        </div>

        {/* Video transcript readiness bar */}
        {hasProject && hasAudio && (
          <div className="mt-2 flex items-center justify-between rounded-lg bg-[#F8F9FC] px-2.5 py-1.5 text-[11px]">
            <span className="flex items-center gap-1.5 text-[#777582]">
              <FileText className="h-3 w-3 text-[#7058C7]" />
              {isTranscribingVideo || videoTranscript?.status === "processing"
                ? "Analyzing spoken video audio…"
                : videoTranscript?.status === "completed"
                  ? `Transcript ready (${videoTranscript.segments.length} segments)`
                  : videoTranscript?.status === "failed"
                    ? "Transcript failed (retry available)"
                    : "Content transcript on demand"}
            </span>
            {videoTranscript?.status !== "completed" &&
              !isTranscribingVideo &&
              videoTranscript?.status !== "processing" && (
                <button
                  type="button"
                  onClick={onTranscribeVideo}
                  className="font-medium text-[#7058C7] hover:underline"
                >
                  Analyze speech
                </button>
              )}
          </div>
        )}
      </div>

      {/* Scrollable Conversation Thread */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {history.length === 0 && !pendingProposal && (
          <div className="rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] p-3">
            <p className="text-xs font-medium text-[#24232B]">
              Speak naturally — no rigid syntax
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[#777582]">
              Describe what you want in English, Hindi, or Hinglish—for example,
              trimming dead air, cleaning filler words, improving voice clarity,
              or reframing for Reels.
            </p>
          </div>
        )}

        {history.map((entry) => (
          <div key={entry.id} className="space-y-1.5">
            {/* User bubble */}
            <div className="ml-6 break-words rounded-xl bg-[#F1F2F7] px-3 py-2 text-xs text-[#24232B]">
              <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-[#777582]">
                You
              </span>
              &ldquo;{entry.userText}&rdquo;
            </div>

            {/* BolCut result bubble (single source of truth for completed, clarification, and failure) */}
            <div
              className={`mr-3 break-words rounded-xl border px-3 py-2 text-xs ${
                entry.status === "completed"
                  ? "border-[#BDD7C6] bg-[#DCEADF]/40 text-[#24232B]"
                  : entry.status === "clarification"
                    ? "border-amber-200 bg-amber-50 text-amber-900"
                    : "border-red-200 bg-red-50 text-red-800"
              }`}
            >
              <div className="mb-1 flex items-center justify-between">
                <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#777582]">
                  {entry.status === "clarification" && (
                    <HelpCircle className="h-3 w-3 text-amber-700" />
                  )}
                  {entry.status === "failed" && (
                    <AlertCircle className="h-3 w-3 text-red-600" />
                  )}
                  BolCut
                </span>
                {entry.revisionNumber !== undefined && (
                  <span className="font-mono text-[10px] text-[#777582]">
                    Rev #{entry.revisionNumber}
                  </span>
                )}
              </div>
              {entry.bullets && entry.bullets.length > 0 ? (
                <ul className="space-y-0.5 text-xs text-[#24232B]">
                  {entry.bullets.map((line, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3 w-3 shrink-0 text-[#214E34]" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="leading-relaxed">{entry.message}</p>
              )}
            </div>
          </div>
        ))}

        {/* Proposed Editing Plan Card (for compact / filler / transcript cuts / partial edits) */}
        {pendingProposal && (
          <div className="rounded-xl border border-[#7058C7]/40 bg-[#EEE9FA]/45 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#24232B]">
                Proposed Editing Plan
              </span>
              {pendingProposal.plan.originalDurationSec !== undefined &&
                pendingProposal.plan.estimatedDurationSec !== undefined && (
                  <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[10px] text-[#5E46B5]">
                    {formatDurationCompact(pendingProposal.plan.originalDurationSec)} →{" "}
                    ~{formatDurationCompact(pendingProposal.plan.estimatedDurationSec)}
                  </span>
                )}
            </div>

            <p className="mt-1.5 text-[11px] leading-relaxed text-[#24232B]">
              {pendingProposal.plan.explanation}
            </p>

            {/* Candidate transcript cuts */}
            {pendingProposal.plan.proposedCuts &&
              pendingProposal.plan.proposedCuts.length > 0 && (
                <div className="mt-2 space-y-1">
                  <span className="block text-[10px] font-semibold uppercase tracking-wide text-[#777582]">
                    Candidate cuts ({pendingProposal.plan.proposedCuts.length})
                  </span>
                  <ul className="max-h-32 space-y-1 overflow-y-auto pr-1">
                    {pendingProposal.plan.proposedCuts.map((cut, idx) => (
                      <li
                        key={`${cut.startMs}-${cut.endMs}-${idx}`}
                        className="flex items-start justify-between gap-2 rounded-lg border border-[#E5E4EB] bg-white px-2 py-1.5 text-[11px]"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-medium text-[#5E46B5]">
                            {(cut.startMs / 1000).toFixed(1)}s–
                            {(cut.endMs / 1000).toFixed(1)}s
                          </span>{" "}
                          <span className="text-[#777582]">· {cut.reason}</span>
                          {cut.textSnippet && (
                            <p className="truncate italic text-[#24232B]">
                              &ldquo;{cut.textSnippet}&rdquo;
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onRemoveProposalCut(idx)}
                          title="Keep this segment"
                          className="shrink-0 rounded p-0.5 text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

            {pendingProposal.plan.warnings?.map((w, idx) => (
              <p
                key={`warn-${idx}`}
                className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900"
              >
                {w}
              </p>
            ))}

            {pendingProposal.plan.unsupportedNotes?.map((u, idx) => (
              <p
                key={`unsup-${idx}`}
                className="mt-1.5 rounded-lg bg-white px-2.5 py-1.5 text-[11px] text-[#777582]"
              >
                {u}
              </p>
            ))}

            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={onCancelProposal}
                className="rounded-lg border border-[#E5E4EB] bg-white px-3 py-1.5 text-xs font-medium text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBusy || pendingProposal.plan.operations.length === 0}
                onClick={onConfirmProposal}
                className="rounded-lg bg-[#7058C7] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#5E46B5] disabled:opacity-45"
              >
                Confirm &amp; Apply
              </button>
            </div>
          </div>
        )}

        {/* Mic Error */}
        {micError && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <span>{micError}</span>
          </div>
        )}

        <div ref={historyEndRef} />
      </div>

      {/* Suggested Commands (hidden when reviewing a proposal to keep composer roomy) */}
      {!pendingProposal && (
        <div className="shrink-0 border-t border-[#E5E4EB] bg-[#F8F9FC] px-4 py-2">
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTED_COMMANDS.map((cmd) => (
              <button
                key={cmd}
                type="button"
                disabled={!hasProject || isListening || isBusy}
                onClick={() => onPickSuggestion(cmd)}
                className="rounded-full border border-[#E5E4EB] bg-white px-2.5 py-1 text-[11px] text-[#24232B] transition hover:border-[#7058C7] hover:bg-[#EEE9FA]/40 disabled:opacity-45"
              >
                {cmd}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Pinned Voice Recorder & Wispr Flow Command Composer */}
      <div className="shrink-0 border-t border-[#E5E4EB] bg-white p-3.5">
        <button
          type="button"
          disabled={!hasProject || isBusy}
          onClick={isListening ? onStopRecording : onStartRecording}
          className={`mb-2.5 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
            isListening
              ? "bg-red-600 text-white hover:bg-red-700"
              : "bg-[#EEE9FA] text-[#7058C7] hover:bg-[#E2D9F8]"
          }`}
        >
          {isListening ? (
            <>
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Recording ({formatTimerSeconds(recordingSeconds)}
              {maxRecordingSec ? ` / ${formatTimerSeconds(maxRecordingSec)}` : ""})
            </>
          ) : interactionState === "transcribing" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Transcribing speech…
            </>
          ) : (
            <>
              <Mic className="h-4 w-4" />
              Speak Edit Command
            </>
          )}
        </button>

        {transcriptMeta && (
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#777582]">
            <span>
              Recognized{transcriptMeta.language ? ` (${transcriptMeta.language})` : ""} ·{" "}
              {transcriptMeta.latencyMs}ms
            </span>
            <span className="font-medium text-[#7058C7]">Review before applying</span>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmitCommand();
          }}
          className="space-y-2"
        >
          <textarea
            rows={2}
            disabled={!hasProject || isListening}
            value={commandText}
            onChange={(e) => onCommandTextChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                onSubmitCommand();
              }
            }}
            placeholder={
              hasProject
                ? "Speak, dictate with Wispr Flow, or type e.g. 'Make it shorter and clear my voice'…"
                : "Upload a video first to enable voice editing…"
            }
            className="w-full resize-none rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] px-3 py-2 text-xs text-[#24232B] placeholder-[#777582] focus:border-[#7058C7] focus:bg-white focus:outline-none disabled:opacity-50"
          />

          <div className="flex items-center justify-between gap-2">
            {commandText.trim() ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={onClearCommand}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#777582] hover:bg-[#F1F2F7] hover:text-[#24232B] disabled:opacity-45"
              >
                <X className="h-3.5 w-3.5" />
                Clear
              </button>
            ) : (
              <span className="text-[11px] text-[#777582]">Enter to submit</span>
            )}

            <button
              type="submit"
              disabled={!hasProject || !commandText.trim() || isListening || isBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#7058C7] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#5E46B5] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {interactionState === "planning" || interactionState === "rendering" ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {interactionState === "planning" ? "Planning…" : "Rendering…"}
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Apply Edit
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
}
