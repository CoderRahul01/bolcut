import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { VideoMetadataSchema, type VideoMetadata } from "@bolcut/shared";
import { z } from "zod";
import { getBinaryCommand } from "./binaries.js";

const execFileAsync = promisify(execFile);

export class MediaValidationError extends Error {
  public readonly code: string;

  constructor(message: string, code = "INVALID_MEDIA") {
    super(message);
    this.name = "MediaValidationError";
    this.code = code;
  }
}

const FfprobeStreamSchema = z.object({
  codec_type: z.string().optional(),
  codec_name: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  r_frame_rate: z.string().optional(),
  avg_frame_rate: z.string().optional(),
  duration: z.string().optional(),
});

const FfprobeFormatSchema = z.object({
  format_name: z.string().optional(),
  duration: z.string().optional(),
  size: z.string().optional(),
  bit_rate: z.string().optional(),
});

const FfprobeOutputSchema = z.object({
  streams: z.array(FfprobeStreamSchema).default([]),
  format: FfprobeFormatSchema.optional(),
});

export function parseFrameRate(raw?: string): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "0/0") return null;

  if (trimmed.includes("/")) {
    const [numStr, denStr] = trimmed.split("/");
    const num = Number(numStr);
    const den = Number(denStr);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0 || num <= 0) {
      return null;
    }
    return Math.round((num / den) * 1000) / 1000;
  }

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.round(parsed * 1000) / 1000
    : null;
}

/**
 * Validates a video file on disk using native ffprobe (no shell execution)
 * and extracts normalized VideoMetadata.
 */
export async function probeVideo(filePath: string): Promise<VideoMetadata> {
  const fileStats = await stat(filePath).catch(() => null);
  if (!fileStats || !fileStats.isFile() || fileStats.size <= 0) {
    throw new MediaValidationError("Uploaded file is empty or unreadable.", "EMPTY_FILE");
  }

  const ffprobeCmd = getBinaryCommand("ffprobe");
  let stdout: string;

  try {
    const result = await execFileAsync(
      ffprobeCmd,
      [
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        filePath,
      ],
      {
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    stdout = result.stdout;
  } catch (err) {
    const reason = err instanceof Error ? err.message : "ffprobe execution failed";
    throw new MediaValidationError(
      `File could not be parsed as valid media: ${reason}`,
      "FFPROBE_FAILED",
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stdout);
  } catch {
    throw new MediaValidationError("FFprobe returned malformed JSON output.", "FFPROBE_PARSE_ERROR");
  }

  const probe = FfprobeOutputSchema.safeParse(parsedJson);
  if (!probe.success) {
    throw new MediaValidationError("FFprobe output did not match expected schema.", "FFPROBE_SCHEMA_ERROR");
  }

  const videoStream = probe.data.streams.find((s) => s.codec_type === "video");
  if (!videoStream) {
    throw new MediaValidationError(
      "No video stream found in uploaded file. Audio-only or non-video files are not supported.",
      "NO_VIDEO_STREAM",
    );
  }

  const width = videoStream.width ?? 0;
  const height = videoStream.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new MediaValidationError("Video stream has invalid dimensions.", "INVALID_DIMENSIONS");
  }

  const rawDuration = Number(probe.data.format?.duration ?? videoStream.duration ?? 0);
  if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
    throw new MediaValidationError(
      "Video has missing or zero duration (static images and corrupt streams are rejected).",
      "INVALID_DURATION",
    );
  }

  const audioStream = probe.data.streams.find((s) => s.codec_type === "audio");
  const fps =
    parseFrameRate(videoStream.avg_frame_rate) ??
    parseFrameRate(videoStream.r_frame_rate);

  const rawBitrate = probe.data.format?.bit_rate
    ? Number(probe.data.format.bit_rate)
    : null;
  const bitrateBps =
    rawBitrate !== null && Number.isFinite(rawBitrate) && rawBitrate >= 0
      ? Math.round(rawBitrate)
      : null;

  return VideoMetadataSchema.parse({
    durationSec: Math.round(rawDuration * 1000) / 1000,
    width,
    height,
    fps,
    videoCodec: videoStream.codec_name ?? null,
    audioCodec: audioStream?.codec_name ?? null,
    hasAudio: Boolean(audioStream),
    bitrateBps,
    formatName: probe.data.format?.format_name ?? null,
    sizeBytes: fileStats.size,
  });
}
