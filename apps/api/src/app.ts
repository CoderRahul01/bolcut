import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import type { ApiConfig } from "./config.js";
import { VideoRepository } from "./db.js";
import { ProjectRepository } from "./projects-db.js";
import {
  cleanupStaleTmpFiles,
  DemoConcurrencyGuard,
  resolveOrMintSessionId,
  setSessionIdOnRequest,
  SlidingWindowRateLimiter,
} from "./public-demo.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerSpeechRoutes } from "./routes/speech.js";
import { registerVideoRoutes } from "./routes/videos.js";
import { ensureStorageDirectories } from "./storage.js";

export interface AppContext {
  app: FastifyInstance;
  repo: VideoRepository;
  projectRepo: ProjectRepository;
  config: ApiConfig;
}

export async function buildApp(
  config: ApiConfig,
  options: { logger?: boolean } = {},
): Promise<AppContext> {
  await ensureStorageDirectories(config.storage);
  await cleanupStaleTmpFiles(config.storage.tmpDir);

  const repo = new VideoRepository(config.storage.dbFile);
  const projectRepo = new ProjectRepository(repo);
  const pendingTasks = new Set<Promise<void>>();
  const concurrencyGuard = new DemoConcurrencyGuard(
    config.maxConcurrentRenders,
    config.maxConcurrentTranscriptions,
  );
  const rateLimiter = new SlidingWindowRateLimiter();

  const app = Fastify({
    logger: options.logger ?? true,
    trustProxy: config.publicDemoMode,
  });

  await app.register(cors, {
    origin:
      config.corsOrigin === "*" || config.corsOrigin === "same-origin"
        ? true
        : config.corsOrigin.split(",").map((s) => s.trim()),
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "OPTIONS"],
    exposedHeaders: [
      "Accept-Ranges",
      "Content-Range",
      "Content-Length",
      "Content-Type",
      "Content-Disposition",
    ],
  });

  await app.register(multipart, {
    limits: {
      files: 1,
      fileSize: config.maxUploadBytes,
    },
  });

  if (config.publicDemoMode) {
    app.addHook("onRequest", async (request, reply) => {
      const sessionId = resolveOrMintSessionId(request, reply, config.sessionSecret);
      setSessionIdOnRequest(request, sessionId);

      const urlPath = request.url.split("?")[0] ?? "";
      if (urlPath === "/health" || urlPath === "/api/health" || request.method === "OPTIONS") {
        return;
      }

      if (request.method === "POST") {
        const perSession = rateLimiter.check(`post:sess:${sessionId}`, 25, 60_000);
        if (!perSession.allowed) {
          reply.header("Retry-After", String(perSession.retryAfterSec));
          return reply.code(429).send({
            error: {
              code: "RATE_LIMITED",
              message: "Demo rate limit reached for your session. Please wait a few seconds.",
            },
          });
        }
        const globalPost = rateLimiter.check("post:global", 80, 60_000);
        if (!globalPost.allowed) {
          reply.header("Retry-After", String(globalPost.retryAfterSec));
          return reply.code(429).send({
            error: {
              code: "DEMO_BUSY",
              message: "Public demo is handling heavy traffic. Please retry in a few seconds.",
            },
          });
        }
      } else {
        const perSessionGet = rateLimiter.check(`get:sess:${sessionId}`, 300, 60_000);
        if (!perSessionGet.allowed) {
          reply.header("Retry-After", String(perSessionGet.retryAfterSec));
          return reply.code(429).send({
            error: {
              code: "RATE_LIMITED",
              message: "Too many requests from this session. Please slow down briefly.",
            },
          });
        }
      }
    });

    app.addHook("onSend", async (_request, reply, payload) => {
      reply.header("Cache-Control", "private, no-store, max-age=0");
      reply.header("Pragma", "no-cache");
      reply.header("X-Content-Type-Options", "nosniff");
      return payload;
    });
  }

  const tmpCleanupInterval = setInterval(() => {
    void cleanupStaleTmpFiles(config.storage.tmpDir);
  }, 10 * 60 * 1000);
  tmpCleanupInterval.unref();

  registerHealthRoutes(app, { config, repo });
  registerVideoRoutes(app, {
    config,
    repo,
    projectRepo,
    pendingTasks,
    concurrencyGuard,
  });
  registerProjectRoutes(app, {
    config,
    projectRepo,
    pendingTasks,
    concurrencyGuard,
  });
  registerSpeechRoutes(app, { config, concurrencyGuard });

  app.addHook("onClose", async () => {
    clearInterval(tmpCleanupInterval);
    if (pendingTasks.size > 0) {
      await Promise.allSettled([...pendingTasks]);
    }
    repo.close();
  });

  return { app, repo, projectRepo, config };
}
