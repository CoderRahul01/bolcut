"use client";

import { CutAudition } from "./CutAudition";
import { selectedReviewOperations, shortKeptSegmentsWarning, SHORT_SECTION_WARNING_PREFIX } from "@bolcut/shared";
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
  Scissors,
  ArrowUpRight,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatDurationCompact, formatProposedOperation, formatTimerSeconds } from "@/lib/format";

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
  selection?: Record<string, boolean>;
}

interface VoiceAssistantPanelProps {
  projectId?: string;
  onPausePreview: () => void;
  hasProject: boolean;
  hasAudio: boolean;
  durationSec: number | null;
  plannerMode?: PlannerMode;
  videoTranscript: VideoTranscript | null;
  isTranscribingVideo: boolean;
  isUpdatingAiConnection: boolean;
  interactionState: VoiceInteractionState;
  recordingSeconds: number;
  maxRecordingSec?: number | null;
  commandText: string;
  pausePacing: "tight" | "balanced" | "relaxed";
  onPausePacingChange: (value: "tight" | "balanced" | "relaxed") => void;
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
  cleanupCount?: number;
  onSpeechCleanup: () => void;
  onSelectCut: (key: string, selected: boolean) => void;
  onReviewCut: (startMs: number) => void;
  onCancelProposal: () => void;
  onClearCommand: () => void;
  onPickSuggestion: (text: string) => void;
  onTranscribeVideo: () => void;
}

const SUGGESTED_COMMANDS = [
  { text: "Starting ke 5 seconds hata do.", needsAudio: false, minDuration: 5 },
  { text: "Meri voice clear karo.", needsAudio: true, minDuration: 0 },
  { text: "Make this an Instagram Reel.", needsAudio: false, minDuration: 0 },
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
    label: "Ready to apply",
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
  projectId, onPausePreview,
  hasProject,
  hasAudio,
  durationSec,
  plannerMode,
  videoTranscript,
  isTranscribingVideo,
  isUpdatingAiConnection,
  interactionState,
  recordingSeconds,
  maxRecordingSec,
  commandText,
  pausePacing,
  onPausePacingChange,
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
  cleanupCount,
  onSelectCut,
  onSpeechCleanup,
  onReviewCut,
  onCancelProposal,
  onClearCommand,
  onPickSuggestion,
  onTranscribeVideo,
}: VoiceAssistantPanelProps) {
  const threadRef = useRef<HTMLDivElement | null>(null);
  const proposalRef = useRef<HTMLDivElement | null>(null);
  const [reviewedCut, setReviewedCut] = useState<string | null>(null);
  const [audition, setAudition] = useState<{ startMs: number; endMs: number } | null>(null);
  const hasProposal = Boolean(pendingProposal);

  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    if (hasProposal && proposalRef.current) {
      const top = proposalRef.current.getBoundingClientRect().top - thread.getBoundingClientRect().top + thread.scrollTop;
      thread.scrollTo({ top: Math.max(0, top - 12), behavior: "smooth" });
    } else {
      thread.scrollTo({ top: thread.scrollHeight, behavior: "smooth" });
    }
  }, [history.length, hasProposal, micError]);

  useEffect(() => { if (!hasProposal) { setReviewedCut(null); setAudition(null); } }, [hasProposal]);

  const isListening = interactionState === "listening";
  const isBusy =
    isUpdatingAiConnection ||
    interactionState === "transcribing" ||
    interactionState === "planning" ||
    interactionState === "rendering";
  const uncheckedVocalCuts = (pendingProposal?.plan.proposedCuts ?? []).filter((cut) =>
    cut.reason.startsWith("Spoken filler") &&
    !(pendingProposal?.selection?.[`${cut.startMs}-${cut.endMs}`] ?? cut.confidence === "high")
  );
  const operations = pendingProposal ? selectedReviewOperations(pendingProposal.plan, pendingProposal.selection) : [];
  const warnings = (pendingProposal?.plan.warnings ?? []).filter((warning) => !warning.startsWith(SHORT_SECTION_WARNING_PREFIX));
  const shortSections = shortKeptSegmentsWarning(operations, Math.round((durationSec ?? 0) * 1000));
  if (shortSections) warnings.push(shortSections);
  const badge = STATE_BADGE_MAP[interactionState];


  return (
    <aside className="studio-assistant flex min-h-0 w-[328px] shrink-0 flex-col border-l border-[#E5E4EB] bg-white xl:w-[368px]">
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
              aria-label={spokenFeedbackEnabled ? "Mute spoken feedback" : "Enable spoken feedback"}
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
                    : "Analyze speech when needed"}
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

      {hasAudio && !pendingProposal && (
        <fieldset className="mx-4 mt-3 rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] px-3 pb-3 pt-2" disabled={isBusy || isListening}>
          <legend className="px-1 text-xs font-semibold text-[#24232B]">Pause pacing</legend>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#EBEAF0] p-1">
            {([ ["tight", "Tight"], ["balanced", "Balanced"], ["relaxed", "More space"] ] as const).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={pausePacing === value} onClick={() => onPausePacingChange(value)} className={`rounded-md px-1 py-1.5 text-[11px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#7058C7] ${pausePacing === value ? "bg-white text-[#4f3a9a] shadow-sm" : "text-[#625b6b] hover:text-[#24232B]"}`}>{label}</button>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-[#625b6b]">Choose how much breathing room to leave between phrases.</p>
          <button type="button" disabled={!hasProject || isTranscribingVideo || videoTranscript?.status === "processing"} onClick={onSpeechCleanup} className="mt-2 w-full rounded-lg bg-[#58438f] px-3 py-2 text-xs font-semibold text-white hover:bg-[#493579] disabled:opacity-45">{cleanupCount ? `Review ${cleanupCount} suggested ${cleanupCount === 1 ? "cut" : "cuts"}` : "Find fillers and pauses"}</button>
          <p className="mt-1 text-[11px] text-[#625b6b]">Review cuts before changing your video.</p>
        </fieldset>
      )}

      {/* Scrollable Conversation Thread */}
      <div ref={threadRef} className="assistant-thread min-h-0 flex-1 overflow-y-auto py-4" aria-live="polite">
        <div className="space-y-3 px-4">
        {history.length === 0 && !pendingProposal && (
          <div className="assistant-intro rounded-xl border border-[#E5E4EB] bg-[#F8F9FC] p-4">
            <p className="text-xs font-medium text-[#24232B]">
              What would you like to change?
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[#777582]">
              Describe a change in English, Hindi, or Hinglish. You can speak, dictate, or type.
            </p>
          </div>
        )}

      {/* Suggested Commands (hidden when reviewing a proposal to keep composer roomy) */}
      {!pendingProposal && history.length === 0 && (
        <div className="assistant-suggestions pb-2">
          <p className="mb-2 text-xs font-semibold text-[#6f667b]">Try a suggestion</p>
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTED_COMMANDS.filter((cmd) =>
              (!cmd.needsAudio || hasAudio) && (durationSec === null || durationSec > cmd.minDuration),
            ).map((cmd) => (
              <button
                key={cmd.text}
                type="button"
                disabled={!hasProject || isListening || isBusy}
                onClick={() => onPickSuggestion(cmd.text)}
                className="rounded-lg border border-[#E5E4EB] bg-white px-3 py-2 text-xs text-[#393244] transition hover:border-[#7058C7] hover:bg-[#EEE9FA]/40 disabled:opacity-45"
              >
                {cmd.text}
              </button>
            ))}
          </div>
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
          <div ref={proposalRef} className="rounded-2xl border border-[#d9d0ef] bg-[#f8f6fd] p-3.5 text-xs shadow-[0_8px_24px_rgba(59,42,87,0.05)]">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#75668f]">Your edit, your call</p>
                <h3 className="mt-1 text-sm font-semibold text-[#24232B]">Review your edit</h3>
              </div>
              {pendingProposal.plan.provider !== "deterministic" && <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-[#5E46B5]">AI suggestion · review</span>}
              {!pendingProposal.plan.proposedCuts?.length && pendingProposal.plan.originalDurationSec !== undefined &&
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

            {pendingProposal.plan.operations.some((op) => op.type !== "cut_segment") && (
              <div className="mt-2 rounded-lg border border-[#E5E4EB] bg-white px-2.5 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-[#777582]">Other changes</span>
                <ul className="mt-1 space-y-1 text-[11px] leading-relaxed text-[#24232B]">
                  {pendingProposal.plan.operations.filter((op) => op.type !== "cut_segment").map((op, index) => <li key={`${op.type}-${index}`}>{formatProposedOperation(op)}</li>)}
                </ul>
              </div>
            )}

            {pendingProposal.plan.proposedCuts && pendingProposal.plan.proposedCuts.length > 0 && (
              <section className="mt-4" aria-label="Suggested cuts">
                <div className="flex items-baseline justify-between gap-2">
                  <h4 className="text-xs font-semibold text-[#30283b]">Suggested cuts</h4>
                  <span className="rounded-full bg-white px-2 py-1 text-[10px] font-medium text-[#6b5d7e]">{pendingProposal.plan.proposedCuts.length} to review</span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[#625b6b]">Select the parts to remove. Uncertain cuts start unchecked.{pendingProposal.plan.operations.some((op) => op.type === "remove_silence") && " Pause removal may still affect this area."}</p>
                {uncheckedVocalCuts.length > 0 && <button type="button"
                  onClick={() => uncheckedVocalCuts.forEach((cut) => onSelectCut(`${cut.startMs}-${cut.endMs}`, true))}
                  className="mt-2 rounded-lg border border-[#d6cce5] px-3 py-2 text-xs font-semibold text-[#514064]">
                  Select {uncheckedVocalCuts.length} remaining vocal {uncheckedVocalCuts.length === 1 ? "filler" : "fillers"}
                </button>}
                <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto pr-1">
                  {pendingProposal.plan.proposedCuts.map((cut, idx) => {
                    const key = `${cut.startMs}-${cut.endMs}`;
                    return (
                      <li key={`${key}-${idx}`} className={`rounded-xl border bg-white p-2.5 transition-colors ${reviewedCut === key ? "border-[#8a74cf] shadow-[0_0_0_1px_#d8cef2]" : "border-[#e7e2ef]"}`}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#75668f]"><Scissors className="h-3 w-3" aria-hidden="true" /> Cut {idx + 1}</div>
                            <p className="mt-1 font-mono text-xs font-semibold tabular-nums text-[#30283b]">{(cut.startMs / 1000).toFixed(3)}s – {(cut.endMs / 1000).toFixed(3)}s</p>
                          </div>
                          <span className="shrink-0 rounded-md bg-[#f4f1f9] px-1.5 py-1 text-[10px] text-[#675978]">{((cut.endMs - cut.startMs) / 1000).toFixed(2)}s</span>
                        </div>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-[#625b6b]">{cut.reason}</p>
                        {cut.confidence === "medium" && <p className="mt-1 text-[10px] font-medium text-[#87520e]">Uncertain · listen closely</p>}
                        {cut.textSnippet && <p className="mt-1 break-words text-[11px] italic leading-relaxed text-[#30283b]">“{cut.textSnippet}”</p>}
                        <div className="mt-2 flex items-center gap-2 border-t border-[#f0edf4] pt-2">
                          <button type="button" onClick={() => { setReviewedCut(key); onReviewCut(cut.startMs); }} aria-label={`Listen to proposed cut from ${(cut.startMs / 1000).toFixed(3)} to ${(cut.endMs / 1000).toFixed(3)} seconds`} className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-[#5e46a5] hover:bg-[#f2eef9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7058C7]">Original <ArrowUpRight className="h-3 w-3" aria-hidden="true" /></button>
                          {projectId && pendingProposal.plan.baseRevisionNumber !== undefined && <button type="button"
                            onClick={() => { onPausePreview(); setAudition({ startMs: cut.startMs, endMs: cut.endMs }); }}
                            className="min-h-8 rounded-lg px-2 text-[11px] font-semibold text-[#5e46a5] hover:bg-[#f2eef9]">Preview cut</button>}
                          <label className="ml-auto flex min-h-8 cursor-pointer items-center gap-2 text-[11px] font-semibold text-[#514a5b]"><input type="checkbox" checked={pendingProposal.selection?.[key] ?? cut.confidence === "high"} onChange={(event) => onSelectCut(key, event.target.checked)} aria-label={`Remove section from ${cut.startMs / 1000} to ${cut.endMs / 1000} seconds`} />Remove</label>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {warnings.map((w, idx) => (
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
                Discard plan
              </button>
              <button
                type="button"
                disabled={isBusy || operations.length === 0}
                onClick={onConfirmProposal}
                className="rounded-lg bg-[#7058C7] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#5E46B5] disabled:opacity-45"
              >
                Apply reviewed edit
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


        </div>
      </div>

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
              Speak your edit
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
          <label htmlFor="edit-command" className="sr-only">Describe your edit</label>
          <textarea
            id="edit-command"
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
              <span className="text-[11px] text-[#777582]">Enter to apply · Shift + Enter for a new line</span>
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
                  Apply edit
                </>
              )}
            </button>
          </div>
        </form>
      </div>
      {audition && projectId && pendingProposal?.plan.baseRevisionNumber !== undefined &&
        <CutAudition projectId={projectId} revision={pendingProposal.plan.baseRevisionNumber} {...audition} onClose={() => setAudition(null)} />}
    </aside>
  );
}
