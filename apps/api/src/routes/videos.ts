import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { copyFile, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  extractAudioForTranscription,
  MediaValidationError,
  probeVideo,
} from "@bolcut/editing-engine";
import {
  ALLOWED_VIDEO_EXTENSIONS,
  getFileExtension,
  isAllowedVideoExtension,
  isAllowedVideoMimeType,
  sanitizeFilename,
  type TranscriptSegment,
} from "@bolcut/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ApiConfig } from "../config.js";
import type { VideoRepository } from "../db.js";
import {
  parseByteRange,
  resolvePlaybackMimeType,
  streamMediaFile,
} from "../media-stream.js";
import type { ProjectRepository } from "../projects-db.js";
import {
  type DemoConcurrencyGuard,
  getSessionIdFromRequest,
  getTotalMediaStorageBytes,
} from "../public-demo.js";

export { parseByteRange };

const IdParamsSchema = z.object({
  id: z.string().uuid(),
});

async function moveFileSafely(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EXDEV") {
      await copyFile(src, dest);
      await unlink(src);
      return;
    }
    throw err;
  }
}

async function cleanupTempFile(filePath: string | null): Promise<void> {
  if (!filePath) return;
  await unlink(filePath).catch(() => undefined);
}

export function registerVideoRoutes(
  app: FastifyInstance,
  deps: {
    config: ApiConfig;
    repo: VideoRepository;
    projectRepo?: ProjectRepository;
    pendingTasks?: Set<Promise<void>>;
    concurrencyGuard?: DemoConcurrencyGuard;
  },
): void {
  const activeTranscriptLocks = new Set<string>();

  function findOwnedVideo(id: string, request: FastifyRequest) {
    const record = deps.repo.findById(id);
    if (!record) return null;
    if (deps.config.publicDemoMode) {
      const sessionId = getSessionIdFromRequest(request);
      if (!sessionId || record.sessionId !== sessionId) {
        return null;
      }
    }
    return record;
  }

  // List all uploaded videos (scoped to current session in public demo mode)
  app.get("/api/videos", async (request: FastifyRequest) => {
    const sessionId = deps.config.publicDemoMode ? getSessionIdFromRequest(request) : null;
    if (deps.config.publicDemoMode && !sessionId) {
      return { videos: [] };
    }
    const videos = deps.repo.list(sessionId);
    return { videos };
  });

  // Inspect single video metadata
  app.get("/api/videos/:id", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsedParams = IdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.code(400).send({
        error: {
          code: "INVALID_ASSET_ID",
          message: "Video ID must be a valid UUID.",
        },
      });
    }

    const record = findOwnedVideo(parsedParams.data.id, request);
    if (!record) {
      return reply.code(404).send({
        error: {
          code: "VIDEO_NOT_FOUND",
          message: "Video asset not found.",
        },
      });
    }

    return { video: record.asset };
  });

  // Upload & validate a real video file
  app.post("/api/videos", async (request: FastifyRequest, reply: FastifyReply) => {
    const sessionId = deps.config.publicDemoMode ? getSessionIdFromRequest(request) : null;

    if (deps.config.publicDemoMode && sessionId && deps.config.maxVideosPerSession !== null) {
      const count = deps.repo.countBySession(sessionId);
      if (count >= deps.config.maxVideosPerSession) {
        return reply.code(429).send({
          error: {
            code: "SESSION_UPLOAD_LIMIT",
            message: `Public demo allows up to ${deps.config.maxVideosPerSession} uploaded videos per session.`,
          },
        });
      }
    }

    if (deps.config.publicDemoMode && deps.config.publicStorageQuotaBytes !== null) {
      let usedBytes = await getTotalMediaStorageBytes(deps.config.storage);
      if (usedBytes >= deps.config.publicStorageQuotaBytes) {
        await deps.repo.evictOldestVideos(
          60 * 60 * 1000,
          {
            originalsDir: deps.config.storage.originalsDir,
            previewsDir: deps.config.storage.previewsDir,
            exportsDir: deps.config.storage.exportsDir,
          },
          sessionId,
        );
        usedBytes = await getTotalMediaStorageBytes(deps.config.storage);
      }
      if (usedBytes >= deps.config.publicStorageQuotaBytes) {
        return reply.code(507).send({
          error: {
            code: "STORAGE_QUOTA_EXCEEDED",
            message: "Public demo storage quota is temporarily full. Please try again later.",
          },
        });
      }
    }
    let part;
    try {
      part = await request.file();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "FST_REQ_FILE_TOO_LARGE") {
        return reply.code(413).send({
          error: {
            code: "FILE_TOO_LARGE",
            message: `Uploaded file exceeds maximum allowed size of ${Math.round(
              deps.config.maxUploadBytes / (1024 * 1024),
            )} MB.`,
          },
        });
      }
      return reply.code(400).send({
        error: {
          code: "INVALID_MULTIPART",
          message: "Expected multipart/form-data upload.",
        },
      });
    }

    if (!part) {
      return reply.code(400).send({
        error: {
          code: "MISSING_FILE",
          message: "No video file was provided in the multipart form.",
        },
      });
    }

    const originalFilename = sanitizeFilename(part.filename || "upload.mp4");
    const mimeType = part.mimetype || "application/octet-stream";

    if (!isAllowedVideoExtension(originalFilename)) {
      part.file.resume();
      return reply.code(400).send({
        error: {
          code: "UNSUPPORTED_FORMAT",
          message: `Unsupported file extension. Allowed extensions: ${ALLOWED_VIDEO_EXTENSIONS.join(", ")}.`,
        },
      });
    }

    if (!isAllowedVideoMimeType(mimeType)) {
      part.file.resume();
      return reply.code(400).send({
        error: {
          code: "UNSUPPORTED_MIME_TYPE",
          message: `Unsupported MIME type '${mimeType}'.`,
        },
      });
    }

    const assetId = randomUUID();
    const ext = getFileExtension(originalFilename) || ".mp4";
    const tempPath = path.join(deps.config.storage.tmpDir, `${assetId}${ext}`);
    const relPath = `${assetId}${ext}`;
    const finalPath = path.join(deps.config.storage.originalsDir, relPath);

    try {
      await pipeline(part.file, createWriteStream(tempPath));

      if (part.file.truncated) {
        await cleanupTempFile(tempPath);
        return reply.code(413).send({
          error: {
            code: "FILE_TOO_LARGE",
            message: `Uploaded file exceeds maximum allowed size of ${Math.round(
              deps.config.maxUploadBytes / (1024 * 1024),
            )} MB.`,
          },
        });
      }

      const metadata = await probeVideo(tempPath);
      if (
        deps.config.maxVideoDurationSec !== null &&
        metadata.durationSec > deps.config.maxVideoDurationSec
      ) {
        await cleanupTempFile(tempPath);
        return reply.code(400).send({
          error: {
            code: "VIDEO_TOO_LONG",
            message: `Uploaded video is ${metadata.durationSec.toFixed(1)}s, exceeding the ${deps.config.maxVideoDurationSec}s public demo limit.`,
          },
        });
      }

      await moveFileSafely(tempPath, finalPath);

      const resolvedMime = resolvePlaybackMimeType(mimeType, originalFilename);
      const createdAt = new Date().toISOString();
      const record = deps.repo.insert({
        id: assetId,
        sessionId,
        originalFilename,
        mimeType: resolvedMime,
        storageRelPath: relPath,
        sizeBytes: metadata.sizeBytes,
        metadata,
        createdAt,
      });

      return reply.code(201).send({ video: record.asset });
    } catch (err) {
      await cleanupTempFile(tempPath);

      if (err instanceof MediaValidationError) {
        return reply.code(400).send({
          error: {
            code: err.code,
            message: err.message,
          },
        });
      }

      const fsErr = err as { code?: string };
      if (fsErr.code === "FST_REQ_FILE_TOO_LARGE") {
        return reply.code(413).send({
          error: {
            code: "FILE_TOO_LARGE",
            message: `Uploaded file exceeds maximum allowed size of ${Math.round(
              deps.config.maxUploadBytes / (1024 * 1024),
            )} MB.`,
          },
        });
      }

      request.log.error(err, "Video upload failed");
      return reply.code(500).send({
        error: {
          code: "UPLOAD_FAILED",
          message: "Failed to process uploaded video.",
        },
      });
    }
  });

  // Stream video media with HTTP Range request support (206 Partial Content)
  const streamMediaHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const parsedParams = IdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.code(400).send({
        error: {
          code: "INVALID_ASSET_ID",
          message: "Video ID must be a valid UUID.",
        },
      });
    }

    const record = findOwnedVideo(parsedParams.data.id, request);
    if (!record) {
      return reply.code(404).send({
        error: {
          code: "VIDEO_NOT_FOUND",
          message: "Video asset not found.",
        },
      });
    }

    const contentType = resolvePlaybackMimeType(
      record.asset.mimeType,
      record.asset.originalFilename,
    );
    return streamMediaFile(request, reply, {
      rootDir: deps.config.storage.originalsDir,
      storageRelPath: record.storageRelPath,
      contentType,
      cacheControl: deps.config.publicDemoMode ? "private, no-store" : undefined,
    });
  };

  app.get("/api/videos/:id/media", streamMediaHandler);

  // Get cached video transcript status & segments
  app.get("/api/videos/:id/transcript", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsedParams = IdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.code(400).send({
        error: { code: "INVALID_ASSET_ID", message: "Video ID must be a valid UUID." },
      });
    }

    const record = findOwnedVideo(parsedParams.data.id, request);
    if (!record) {
      return reply.code(404).send({
        error: { code: "VIDEO_NOT_FOUND", message: "Video asset not found." },
      });
    }

    const transcript = deps.projectRepo?.getVideoTranscript(record.asset.id) ?? null;
    return {
      videoId: record.asset.id,
      transcript: transcript ?? {
        videoId: record.asset.id,
        status: "idle",
        language: null,
        durationSec: null,
        fullText: "",
        segments: [],
        error: null,
        createdAt: record.asset.createdAt,
        updatedAt: record.asset.createdAt,
      },
    };
  });

  // Trigger non-blocking on-demand video transcription with word-level timestamps
  app.post("/api/videos/:id/transcribe", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsedParams = IdParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.code(400).send({
        error: { code: "INVALID_ASSET_ID", message: "Video ID must be a valid UUID." },
      });
    }

    const record = findOwnedVideo(parsedParams.data.id, request);
    if (!record) {
      return reply.code(404).send({
        error: { code: "VIDEO_NOT_FOUND", message: "Video asset not found." },
      });
    }

    if (!record.asset.metadata.hasAudio) {
      return reply.code(400).send({
        error: {
          code: "NO_AUDIO_TRACK",
          message: "This video has no audio track to transcribe.",
        },
      });
    }

    if (!deps.projectRepo) {
      return reply.code(500).send({
        error: { code: "TRANSCRIPT_STORE_UNAVAILABLE", message: "Project repository unavailable." },
      });
    }

    const query = request.query as { force?: string } | undefined;
    const forceRetranscribe = query?.force === "1" || query?.force === "true";

    const existing = deps.projectRepo.getVideoTranscript(record.asset.id);
    if (!forceRetranscribe && existing?.status === "completed") {
      return reply.code(200).send({ cached: true, transcript: existing });
    }

    if (activeTranscriptLocks.has(record.asset.id) || existing?.status === "processing") {
      return reply.code(202).send({ cached: false, transcript: existing });
    }

    const sessionId = deps.config.publicDemoMode ? getSessionIdFromRequest(request) : null;
    if (
      deps.concurrencyGuard &&
      !deps.concurrencyGuard.tryAcquireTranscription(sessionId, deps.config.publicDemoMode)
    ) {
      return reply.code(429).send({
        error: {
          code: "DEMO_BUSY",
          message: "Speech recognition is busy processing another clip. Please retry in a few seconds.",
        },
      });
    }

    activeTranscriptLocks.add(record.asset.id);
    const processing = deps.projectRepo.upsertVideoTranscriptProcessing(record.asset.id);
    const projectRepo = deps.projectRepo;
    const sttTimeoutMs = deps.config.publicDemoMode ? 120_000 : 300_000;

    const jobPromise = (async () => {
      const tempWav = path.join(deps.config.storage.tmpDir, `stt-${randomUUID()}.wav`);
      const sourceVideoPath = path.join(deps.config.storage.originalsDir, record.storageRelPath);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), sttTimeoutMs);

      try {
        await extractAudioForTranscription(sourceVideoPath, tempWav);
        const wavBytes = await readFile(tempWav);

        const form = new FormData();
        form.append(
          "file",
          new Blob([new Uint8Array(wavBytes)], { type: "audio/wav" }),
          "video-audio.wav",
        );
        form.append("word_timestamps", "true");

        const speechUrl = `${deps.config.speechServiceUrl.replace(/\/$/, "")}/transcribe`;
        const res = await fetch(speechUrl, {
          method: "POST",
          body: form,
          signal: controller.signal,
        });

        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(
            `Speech service returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
          );
        }

        const data = (await res.json()) as {
          text?: string;
          language?: string | null;
          duration?: number | null;
          segments?: TranscriptSegment[];
        };

        projectRepo.completeVideoTranscript(record.asset.id, {
          language: data.language ?? null,
          durationSec: data.duration ?? null,
          fullText: data.text ?? "",
          segments: data.segments ?? [],
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Failed to transcribe video audio.";
        request.log.error(err, "Video transcription failed");
        projectRepo.failVideoTranscript(record.asset.id, msg);
      } finally {
        clearTimeout(timeout);
        activeTranscriptLocks.delete(record.asset.id);
        deps.concurrencyGuard?.releaseTranscription(sessionId, deps.config.publicDemoMode);
        await cleanupTempFile(tempWav);
      }
    })();

    deps.pendingTasks?.add(jobPromise);
    void jobPromise.finally(() => {
      deps.pendingTasks?.delete(jobPromise);
    });

    return reply.code(202).send({ cached: false, transcript: processing });
  });
}
