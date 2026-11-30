import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import type { ApiConfig } from "./config.js";
import { VideoRepository } from "./db.js";
import { ProjectRepository } from "./projects-db.js";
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

  const repo = new VideoRepository(config.storage.dbFile);
  const projectRepo = new ProjectRepository(repo);
  const pendingTasks = new Set<Promise<void>>();

  const app = Fastify({
    logger: options.logger ?? true,
  });

  await app.register(cors, {
    origin: config.corsOrigin === "*" ? true : config.corsOrigin.split(",").map((s) => s.trim()),
    methods: ["GET", "HEAD", "POST", "OPTIONS"],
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

  registerHealthRoutes(app, { config, repo });
  registerVideoRoutes(app, { config, repo, projectRepo, pendingTasks });
  registerProjectRoutes(app, { config, projectRepo, pendingTasks });
  registerSpeechRoutes(app, { config });

  app.addHook("onClose", async () => {
    if (pendingTasks.size > 0) {
      await Promise.allSettled([...pendingTasks]);
    }
    repo.close();
  });

  return { app, repo, projectRepo, config };
}
