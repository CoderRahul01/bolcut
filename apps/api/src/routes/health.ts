import { checkBinary, getPlannerMode } from "@bolcut/editing-engine";
import { HealthResponseSchema, type SpeechHealth } from "@bolcut/shared";
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.js";
import type { VideoRepository } from "../db.js";
import { checkStorageWritable } from "../storage.js";

async function probeSpeechHealth(speechServiceUrl: string): Promise<SpeechHealth> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`${speechServiceUrl.replace(/\/$/, "")}/health`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        reachable: false,
        status: `http_${res.status}`,
        modelLoaded: false,
        modelName: null,
      };
    }
    const data = (await res.json()) as {
      status?: string;
      model_loaded?: boolean;
      model_name?: string;
      device?: string;
      compute_type?: string;
    };
    return {
      reachable: true,
      status: data.status ?? "ok",
      modelLoaded: Boolean(data.model_loaded),
      modelName: data.model_name ?? null,
      device: data.device ?? null,
      computeType: data.compute_type ?? null,
    };
  } catch {
    return {
      reachable: false,
      status: "unreachable",
      modelLoaded: false,
      modelName: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { config: ApiConfig; repo: VideoRepository },
): void {
  const handler = async (_request: unknown, reply: { code: (s: number) => { send: (b: unknown) => unknown } }) => {
    const [ffmpeg, ffprobe, storageOk, speech] = await Promise.all([
      checkBinary("ffmpeg"),
      checkBinary("ffprobe"),
      checkStorageWritable(deps.config.storage),
      probeSpeechHealth(deps.config.speechServiceUrl),
    ]);
    const dbOk = deps.repo.ping();

    const healthy = ffmpeg.available && ffprobe.available && storageOk && dbOk;
    const payload = HealthResponseSchema.parse({
      status: healthy ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      ffmpeg,
      ffprobe,
      storage: {
        ok: storageOk,
        dataDir: deps.config.storage.dataDir,
      },
      database: {
        ok: dbOk,
      },
      speech,
      planner: getPlannerMode(),
    });

    return reply.code(healthy ? 200 : 503).send(payload);
  };

  app.get("/health", handler);
  app.get("/api/health", handler);
}
