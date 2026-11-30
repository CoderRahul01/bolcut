import { TranscriptResponseSchema } from "@bolcut/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../config.js";

const MAX_AUDIO_UPLOAD_BYTES = 25 * 1024 * 1024;

export function registerSpeechRoutes(
  app: FastifyInstance,
  deps: { config: ApiConfig },
): void {
  app.post("/api/speech/transcribe", async (request: FastifyRequest, reply: FastifyReply) => {
    let part;
    try {
      part = await request.file({
        limits: {
          files: 1,
          fileSize: MAX_AUDIO_UPLOAD_BYTES,
        },
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "FST_REQ_FILE_TOO_LARGE") {
        return reply.code(413).send({
          error: {
            code: "AUDIO_TOO_LARGE",
            message: "Audio recording exceeds 25 MB limit.",
          },
        });
      }
      return reply.code(400).send({
        error: {
          code: "INVALID_MULTIPART",
          message: "Expected multipart/form-data with an audio file.",
        },
      });
    }

    if (!part) {
      return reply.code(400).send({
        error: {
          code: "MISSING_AUDIO",
          message: "No audio file was provided.",
        },
      });
    }

    const chunks: Buffer[] = [];
    for await (const chunk of part.file) {
      chunks.push(chunk as Buffer);
    }
    if (part.file.truncated) {
      return reply.code(413).send({
        error: {
          code: "AUDIO_TOO_LARGE",
          message: "Audio recording exceeds 25 MB limit.",
        },
      });
    }
    const audioBuffer = Buffer.concat(chunks);
    if (audioBuffer.byteLength === 0) {
      return reply.code(400).send({
        error: {
          code: "EMPTY_AUDIO",
          message: "Recorded audio clip was empty.",
        },
      });
    }

    const filename = part.filename || "recording.webm";
    const mimeType = part.mimetype || "audio/webm";
    const languageField =
      typeof (part.fields?.language as { value?: unknown } | undefined)?.value === "string"
        ? String((part.fields.language as { value: string }).value).trim()
        : "";

    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(audioBuffer)], { type: mimeType }),
      filename,
    );
    if (languageField) {
      form.append("language", languageField);
    }

    const speechUrl = `${deps.config.speechServiceUrl.replace(/\/$/, "")}/transcribe`;
    const startedAt = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90_000);

    try {
      const upstream = await fetch(speechUrl, {
        method: "POST",
        body: form,
        signal: controller.signal,
      });

      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => "");
        return reply.code(502).send({
          error: {
            code: "SPEECH_SERVICE_ERROR",
            message: `Speech service returned HTTP ${upstream.status}${detail ? `: ${detail}` : ""}`,
          },
        });
      }

      const raw = (await upstream.json()) as {
        text?: string;
        language?: string | null;
        language_probability?: number | null;
        duration?: number | null;
        segments?: Array<{ start: number; end: number; text: string }>;
      };

      const latencyMs = Math.round(performance.now() - startedAt);
      const payload = TranscriptResponseSchema.parse({
        text: raw.text ?? "",
        language: raw.language ?? null,
        languageProbability: raw.language_probability ?? null,
        durationSec: raw.duration ?? null,
        segments: raw.segments ?? [],
        latencyMs,
      });

      return reply.code(200).send(payload);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Speech service could not be reached.";
      return reply.code(503).send({
        error: {
          code: "SPEECH_UNAVAILABLE",
          message: `Local speech recognition unavailable (${message}). You can still dictate with Wispr Flow or type your command directly.`,
        },
      });
    } finally {
      clearTimeout(timeout);
    }
  });
}
