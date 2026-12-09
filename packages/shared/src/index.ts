import { z } from "zod";
import { VideoAssetSchema } from "./media.js";

export * from "./media.js";
export * from "./editing.js";
export * from "./captions.js";
export * from "./cut-review.js";

export const ALLOWED_VIDEO_EXTENSIONS = [
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".m4v",
] as const;

export const ALLOWED_VIDEO_MIME_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/x-m4v",
  "application/octet-stream",
] as const;

export const BinaryStatusSchema = z.object({
  available: z.boolean(),
  version: z.string().nullable(),
  path: z.string().nullable(),
  error: z.string().optional(),
});

export type BinaryStatus = z.infer<typeof BinaryStatusSchema>;

export const SpeechHealthSchema = z.object({
  reachable: z.boolean(),
  status: z.string(),
  modelLoaded: z.boolean(),
  modelName: z.string().nullable(),
  device: z.string().nullable().optional(),
  computeType: z.string().nullable().optional(),
});

export type SpeechHealth = z.infer<typeof SpeechHealthSchema>;

export const PlannerModeSchema = z.object({
  activeProvider: z.enum(["deterministic", "claude", "openrouter", "cloudflare", "ollama"]),
  claudeConfigured: z.boolean(),
  openrouterConfigured: z.boolean().optional(),
  cloudflareConfigured: z.boolean().optional(),
  ollamaConfigured: z.boolean(),
});

export type PlannerMode = z.infer<typeof PlannerModeSchema>;

export const PublicDemoLimitsSchema = z.object({
  enabled: z.boolean(),
  maxUploadMb: z.number().int().positive(),
  maxVideoDurationSec: z.number().int().positive(),
  maxRecordingSec: z.number().int().positive(),
});

export type PublicDemoLimits = z.infer<typeof PublicDemoLimitsSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  timestamp: z.string(),
  ffmpeg: BinaryStatusSchema,
  ffprobe: BinaryStatusSchema,
  storage: z.object({
    ok: z.boolean(),
    dataDir: z.string(),
  }),
  database: z.object({
    ok: z.boolean(),
  }),
  speech: SpeechHealthSchema.optional(),
  planner: PlannerModeSchema.optional(),
  publicDemo: PublicDemoLimitsSchema.optional(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const VideoUploadResponseSchema = z.object({
  video: VideoAssetSchema,
});

export type VideoUploadResponse = z.infer<typeof VideoUploadResponseSchema>;

export const VideoListResponseSchema = z.object({
  videos: z.array(VideoAssetSchema),
});

export type VideoListResponse = z.infer<typeof VideoListResponseSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

export function getFileExtension(filename: string): string {
  const trimmed = filename.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return "";
  }
  return trimmed.slice(lastDot);
}

export function isAllowedVideoExtension(filename: string): boolean {
  const ext = getFileExtension(filename);
  return (ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(ext);
}

export function isAllowedVideoMimeType(mimeType: string): boolean {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (ALLOWED_VIDEO_MIME_TYPES as readonly string[]).includes(normalized);
}

export function sanitizeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? "video.mp4";
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.length > 0 ? cleaned.slice(0, 180) : "video.mp4";
}
