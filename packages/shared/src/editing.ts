import { z } from "zod";
import { VideoAssetSchema, VideoMetadataSchema } from "./media.js";

export const AspectRatioSchema = z.enum(["16:9", "9:16", "1:1"]);
export type AspectRatio = z.infer<typeof AspectRatioSchema>;

export const AspectFramingSchema = z.enum(["crop", "pad"]);
export type AspectFraming = z.infer<typeof AspectFramingSchema>;

export const NoiseReductionStrengthSchema = z.enum(["light", "medium", "strong"]);
export type NoiseReductionStrength = z.infer<typeof NoiseReductionStrengthSchema>;

export const TrimStartOperationSchema = z.object({
  type: z.literal("trim_start"),
  durationMs: z.number().int().positive(),
});

export const TrimEndOperationSchema = z.object({
  type: z.literal("trim_end"),
  durationMs: z.number().int().positive(),
});

export const CutSegmentOperationSchema = z
  .object({
    type: z.literal("cut_segment"),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
  })
  .refine((op) => op.endMs > op.startMs, {
    message: "cut_segment endMs must be greater than startMs.",
  });

export const RemoveSilenceOperationSchema = z.object({
  type: z.literal("remove_silence"),
  silenceThresholdDb: z.number().min(-70).max(-10).default(-35),
  minSilenceMs: z.number().int().min(150).max(10000).default(600),
  paddingMs: z.number().int().min(0).max(1000).default(120),
});

export const NormalizeAudioOperationSchema = z.object({
  type: z.literal("normalize_audio"),
  targetLufs: z.number().min(-30).max(-5).default(-16),
});

export const ReduceNoiseOperationSchema = z.object({
  type: z.literal("reduce_noise"),
  strength: NoiseReductionStrengthSchema.default("medium"),
});

export const ZoomOperationSchema = z
  .object({
    type: z.literal("zoom"),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
    scale: z.number().min(1.05).max(3.0).default(1.25),
    animation: z.enum(["instant", "smooth"]).optional(),
  })
  .refine((op) => op.endMs > op.startMs, {
    message: "zoom endMs must be greater than startMs.",
  });

export const SetAspectRatioOperationSchema = z.object({
  type: z.literal("set_aspect_ratio"),
  aspectRatio: AspectRatioSchema,
  framing: AspectFramingSchema.default("crop"),
});

export const UndoOperationSchema = z.object({
  type: z.literal("undo"),
});

export const ExecutableEditOperationSchema = z.union([
  TrimStartOperationSchema,
  TrimEndOperationSchema,
  CutSegmentOperationSchema,
  RemoveSilenceOperationSchema,
  NormalizeAudioOperationSchema,
  ReduceNoiseOperationSchema,
  ZoomOperationSchema,
  SetAspectRatioOperationSchema,
]);

export type ExecutableEditOperation = z.infer<typeof ExecutableEditOperationSchema>;

export const EditOperationSchema = z.union([
  TrimStartOperationSchema,
  TrimEndOperationSchema,
  CutSegmentOperationSchema,
  RemoveSilenceOperationSchema,
  NormalizeAudioOperationSchema,
  ReduceNoiseOperationSchema,
  ZoomOperationSchema,
  SetAspectRatioOperationSchema,
  UndoOperationSchema,
]);

export type EditOperation = z.infer<typeof EditOperationSchema>;

export const TimelineSegmentSchema = z.object({
  sourceStartMs: z.number().int().nonnegative(),
  sourceEndMs: z.number().int().positive(),
  outputStartMs: z.number().int().nonnegative(),
  outputEndMs: z.number().int().positive(),
});

export type TimelineSegment = z.infer<typeof TimelineSegmentSchema>;

export const ProjectRevisionSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  revisionNumber: z.number().int().nonnegative(),
  parentRevisionNumber: z.number().int().nonnegative().nullable(),
  operations: z.array(EditOperationSchema),
  timelineMap: z.array(TimelineSegmentSchema),
  metadata: VideoMetadataSchema,
  previewMediaUrl: z.string(),
  commandText: z.string().nullable(),
  summary: z.string(),
  createdAt: z.string(),
});

export type ProjectRevision = z.infer<typeof ProjectRevisionSchema>;

export const ProjectStatusSchema = z.enum(["idle", "rendering", "error"]);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  sourceVideoId: z.string().uuid(),
  sourceVideo: VideoAssetSchema,
  activeRevisionNumber: z.number().int().nonnegative(),
  status: ProjectStatusSchema,
  activeJobId: z.string().uuid().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Project = z.infer<typeof ProjectSchema>;

export const RenderJobKindSchema = z.enum(["edit", "export"]);
export type RenderJobKind = z.infer<typeof RenderJobKindSchema>;

export const RenderJobStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type RenderJobStatus = z.infer<typeof RenderJobStatusSchema>;

export const RenderJobSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  kind: RenderJobKindSchema,
  status: RenderJobStatusSchema,
  targetRevisionNumber: z.number().int().nonnegative().nullable(),
  exportMediaUrl: z.string().nullable(),
  downloadFilename: z.string().nullable(),
  error: z.string().nullable(),
  progressPct: z.number().int().min(0).max(100).default(0),
  progressStage: z.string().nullable().default(null),
  operations: z.array(EditOperationSchema),
  commandText: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type RenderJob = z.infer<typeof RenderJobSchema>;

export const ProjectDetailsResponseSchema = z.object({
  project: ProjectSchema,
  revisions: z.array(ProjectRevisionSchema),
  activeRevision: ProjectRevisionSchema,
  latestJob: RenderJobSchema.nullable(),
});

export type ProjectDetailsResponse = z.infer<typeof ProjectDetailsResponseSchema>;

export const WordTimestampSchema = z.object({
  word: z.string(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  probability: z.number().optional(),
});

export type WordTimestamp = z.infer<typeof WordTimestampSchema>;

export const TranscriptSegmentSchema = z.object({
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  text: z.string(),
  words: z.array(WordTimestampSchema).optional(),
});

export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

export const TranscriptResponseSchema = z.object({
  text: z.string(),
  language: z.string().nullable(),
  languageProbability: z.number().nullable(),
  durationSec: z.number().nullable(),
  segments: z.array(TranscriptSegmentSchema),
  latencyMs: z.number().nonnegative(),
});

export type TranscriptResponse = z.infer<typeof TranscriptResponseSchema>;

export const VideoTranscriptStatusSchema = z.enum([
  "idle",
  "processing",
  "completed",
  "failed",
]);
export type VideoTranscriptStatus = z.infer<typeof VideoTranscriptStatusSchema>;

export const VideoTranscriptSchema = z.object({
  videoId: z.string().uuid(),
  status: VideoTranscriptStatusSchema,
  language: z.string().nullable(),
  durationSec: z.number().nullable(),
  fullText: z.string(),
  segments: z.array(TranscriptSegmentSchema),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type VideoTranscript = z.infer<typeof VideoTranscriptSchema>;

export const CutCandidateSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
  reason: z.string(),
  textSnippet: z.string().optional(),
  confidence: z.enum(["high", "medium"]),
});

export type CutCandidate = z.infer<typeof CutCandidateSchema>;

export const PlannerProviderSchema = z.enum([
  "external",
  "deterministic",
  "claude",
  "openrouter",
  "cloudflare",
  "ollama",
]);
export type PlannerProvider = z.infer<typeof PlannerProviderSchema>;

export const CommandPlanResultSchema = z.object({
  baseRevisionNumber: z.number().int().nonnegative().optional(),
  status: z.enum(["planned", "proposal", "clarification_needed"]),
  operations: z.array(EditOperationSchema),
  explanation: z.string(),
  clarification: z.string().optional(),
  provider: PlannerProviderSchema,
  modelUsed: z.string().optional(),
  requiresTranscript: z.boolean().optional(),
  proposedCuts: z.array(CutCandidateSchema).optional(),
  originalDurationSec: z.number().positive().optional(),
  estimatedDurationSec: z.number().nonnegative().optional(),
  warnings: z.array(z.string()).optional(),
  unsupportedNotes: z.array(z.string()).optional(),
});

export type CommandPlanResult = z.infer<typeof CommandPlanResultSchema>;
