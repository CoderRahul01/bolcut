import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { getFileExtension } from "@bolcut/shared";
import type { FastifyReply, FastifyRequest } from "fastify";

export interface ByteRange {
  start: number;
  end: number;
}

export function parseByteRange(rangeHeader: string, fileSize: number): ByteRange | null {
  if (!rangeHeader.startsWith("bytes=")) {
    return null;
  }
  const spec = rangeHeader.slice("bytes=".length).split(",")[0]?.trim();
  if (!spec || !spec.includes("-")) {
    return null;
  }

  const [rawStart, rawEnd] = spec.split("-", 2);
  if (rawStart === "" && rawEnd === "") {
    return null;
  }

  if (rawStart === "") {
    const suffixLength = Number(rawEnd);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
      return null;
    }
    const start = Math.max(0, fileSize - suffixLength);
    const end = fileSize - 1;
    return start <= end ? { start, end } : null;
  }

  const start = Number(rawStart);
  if (!Number.isInteger(start) || start < 0 || start >= fileSize) {
    return null;
  }

  if (rawEnd === "") {
    return { start, end: fileSize - 1 };
  }

  const parsedEnd = Number(rawEnd);
  if (!Number.isInteger(parsedEnd) || parsedEnd < start) {
    return null;
  }

  return {
    start,
    end: Math.min(parsedEnd, fileSize - 1),
  };
}

export function resolvePlaybackMimeType(storedMime: string, filename: string): string {
  if (storedMime && storedMime !== "application/octet-stream") {
    return storedMime;
  }
  const ext = getFileExtension(filename);
  switch (ext) {
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".webm":
      return "video/webm";
    case ".mkv":
      return "video/x-matroska";
    default:
      return "application/octet-stream";
  }
}

/**
 * Serves a media file within rootDir safely with full HTTP Byte-Range support.
 */
export async function streamMediaFile(
  request: FastifyRequest,
  reply: FastifyReply,
  options: {
    rootDir: string;
    storageRelPath: string;
    contentType: string;
    downloadFilename?: string | null;
    cacheControl?: string;
  },
) {
  const rootResolved = path.resolve(options.rootDir);
  const fileResolved = path.resolve(rootResolved, options.storageRelPath);

  if (!fileResolved.startsWith(`${rootResolved}${path.sep}`)) {
    return reply.code(403).send({
      error: {
        code: "FORBIDDEN_PATH",
        message: "Invalid storage path.",
      },
    });
  }

  const fileStats = await stat(fileResolved).catch(() => null);
  if (!fileStats || !fileStats.isFile()) {
    return reply.code(404).send({
      error: {
        code: "MEDIA_FILE_MISSING",
        message: "Stored media file could not be found on disk.",
      },
    });
  }

  const fileSize = fileStats.size;
  const rangeHeader = request.headers.range;

  reply.header("Accept-Ranges", "bytes");
  reply.header("Content-Type", options.contentType);
  reply.header("Cache-Control", options.cacheControl ?? "public, max-age=3600");
  if (options.downloadFilename) {
    reply.header(
      "Content-Disposition",
      `attachment; filename="${options.downloadFilename.replace(/"/g, "")}"`,
    );
  }

  if (rangeHeader) {
    const byteRange = parseByteRange(rangeHeader, fileSize);
    if (!byteRange) {
      reply.header("Content-Range", `bytes */${fileSize}`);
      return reply.code(416).send();
    }

    const { start, end } = byteRange;
    const chunkSize = end - start + 1;

    reply.code(206);
    reply.header("Content-Range", `bytes ${start}-${end}/${fileSize}`);
    reply.header("Content-Length", String(chunkSize));

    if (request.method === "HEAD") {
      return reply.send();
    }

    return reply.send(createReadStream(fileResolved, { start, end }));
  }

  reply.code(200);
  reply.header("Content-Length", String(fileSize));

  if (request.method === "HEAD") {
    return reply.send();
  }

  return reply.send(createReadStream(fileResolved));
}
