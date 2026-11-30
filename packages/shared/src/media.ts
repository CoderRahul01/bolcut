import { z } from "zod";

export const VideoMetadataSchema = z.object({
  durationSec: z.number().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive().nullable(),
  videoCodec: z.string().nullable(),
  audioCodec: z.string().nullable(),
  hasAudio: z.boolean(),
  bitrateBps: z.number().int().nonnegative().nullable(),
  formatName: z.string().nullable(),
  sizeBytes: z.number().int().positive(),
});

export type VideoMetadata = z.infer<typeof VideoMetadataSchema>;

export const VideoAssetSchema = z.object({
  id: z.string().uuid(),
  originalFilename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().positive(),
  mediaUrl: z.string(),
  metadata: VideoMetadataSchema,
  createdAt: z.string(),
});

export type VideoAsset = z.infer<typeof VideoAssetSchema>;
