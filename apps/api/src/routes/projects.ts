import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  applyEditOperations,
  renderCutAudition,
  describeOperation,
  durationSecToMs,
  detectSilenceIntervalsMs,
  EditValidationError,
  exportProjectMp4,
  getPlannerMode,
  planEditCommand,
  planEditCommandDeterministically,
  resolvePauseCandidates,
  validateOperationsSequence,
} from "@bolcut/editing-engine";
import {
  SPEECH_CLEANUP_COMMAND,
  EditOperationSchema,
  buildRevisionSrt,
  sanitizeFilename,
  shortKeptSegmentsWarning,
  type EditOperation,
  type ExecutableEditOperation,
} from "@bolcut/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ApiConfig } from "../config.js";
import { resolvePlaybackMimeType, streamMediaFile } from "../media-stream.js";
import type { ProjectRepository } from "../projects-db.js";
import { type DemoConcurrencyGuard, getSessionIdFromRequest } from "../public-demo.js";

const CreateProjectBodySchema = z.object({
  videoId: z.string().uuid(),
});

const ProjectIdParamsSchema = z.object({
  id: z.string().uuid(),
});

const RevisionParamsSchema = z.object({
  id: z.string().uuid(),
  rev: z.coerce.number().int().nonnegative(),
});

const JobParamsSchema = z.object({
  id: z.string().uuid(),
  jobId: z.string().uuid(),
});

const PacingSchema = z.enum(["tight", "balanced", "relaxed"]);
const PlanBodySchema = z.object({
  command: z.string().min(1),
  pacing: PacingSchema.optional(),
});

const CaptionCorrectionSchema = z.object({
  segmentIndex: z.number().int().nonnegative(), wordIndex: z.number().int().nonnegative(),
  sourceStartMs: z.number().int().nonnegative(), sourceEndMs: z.number().int().nonnegative(),
  originalText: z.string().max(1000), text: z.string().trim().min(1).max(120).refine((value) => !/[\r\n]/.test(value)),
});

const ApplyEditsBodySchema = z
  .object({
    command: z.string().optional(),
    pacing: PacingSchema.optional(),
    operations: z.array(EditOperationSchema).optional(),
    expectedRevisionNumber: z.number().int().nonnegative().optional(),
  })
  .refine(
    (body) => Boolean(body.command?.trim()) || (body.operations && body.operations.length > 0),
    { message: "Provide either a non-empty command or operations array." },
  );

export function registerProjectRoutes(
  app: FastifyInstance,
  deps: {
    config: ApiConfig;
    projectRepo: ProjectRepository;
    pendingTasks: Set<Promise<void>>;
    concurrencyGuard?: DemoConcurrencyGuard;
  },
): void {
  const activeProjectLocks = new Set<string>();
  const activeJobControllers = new Map<string, AbortController>();

  function isProjectOwnedByRequest(projectId: string, request: FastifyRequest): boolean {
    if (!deps.config.publicDemoMode) return true;
    const sessionId = getSessionIdFromRequest(request);
    if (!sessionId) return false;
    return deps.projectRepo.getProjectSessionId(projectId) === sessionId;
  }

  function isVideoOwnedByRequest(videoId: string, request: FastifyRequest): boolean {
    if (!deps.config.publicDemoMode) return true;
    const sessionId = getSessionIdFromRequest(request);
    if (!sessionId) return false;
    return deps.projectRepo.getVideoSessionId(videoId) === sessionId;
  }

  function recoverIfOrphanedRenderingJob(projectId: string): void {
    const details = deps.projectRepo.getProjectDetails(projectId);
    if (!details) return;
    const job = details.latestJob;
    if (
      details.project.status === "rendering" &&
      job &&
      (job.status === "queued" || job.status === "running") &&
      !activeProjectLocks.has(projectId) &&
      !activeJobControllers.has(job.id)
    ) {
      deps.projectRepo.failJobPreservingRevision({
        jobId: job.id,
        projectId,
        error: "Render process was no longer active; previous revision preserved.",
      });
    }
  }

  function trackBackgroundTask(task: Promise<void>): void {
    deps.pendingTasks.add(task);
    void task.finally(() => {
      deps.pendingTasks.delete(task);
    });
  }

  function performUndo(projectId: string, reply: FastifyReply) {
    if (activeProjectLocks.has(projectId)) {
      return reply.code(409).send({
        error: {
          code: "PROJECT_BUSY",
          message: "A render transaction is already in progress for this project.",
        },
      });
    }

    const current = deps.projectRepo.getProjectDetails(projectId);
    if (!current) {
      return reply.code(404).send({
        error: {
          code: "PROJECT_NOT_FOUND",
          message: "Project not found.",
        },
      });
    }

    if (current.activeRevision.parentRevisionNumber === null) {
      return reply.code(400).send({
        error: {
          code: "CANNOT_UNDO",
          message: "Already at the original upload (Revision 0); nothing to undo.",
        },
      });
    }

    const updated = deps.projectRepo.undoRevision(projectId);
    if (!updated) {
      return reply.code(400).send({
        error: {
          code: "CANNOT_UNDO",
          message: "Unable to undo revision.",
        },
      });
    }

    return reply.code(200).send({
      undone: true,
      ...updated,
    });
  }

  // Create (or initialize) a project from an uploaded source video
  app.post("/api/projects", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = CreateProjectBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: "Request body must contain a valid videoId UUID.",
        },
      });
    }

    const sessionId = deps.config.publicDemoMode ? getSessionIdFromRequest(request) : null;
    if (!isVideoOwnedByRequest(parsed.data.videoId, request)) {
      return reply.code(404).send({
        error: {
          code: "VIDEO_NOT_FOUND",
          message: "Source video not found.",
        },
      });
    }

    const existing = deps.projectRepo.findLatestProjectForVideo(
      parsed.data.videoId,
      sessionId,
    );
    if (existing) {
      const details = deps.projectRepo.getProjectDetails(existing.id);
      if (details) {
        return reply.code(200).send(details);
      }
    }

    const created = deps.projectRepo.createProject(parsed.data.videoId, sessionId);
    if (!created) {
      return reply.code(404).send({
        error: {
          code: "VIDEO_NOT_FOUND",
          message: "Source video not found.",
        },
      });
    }

    return reply.code(201).send(created);
  });

  // List projects
  app.get("/api/projects", async (request: FastifyRequest) => {
    const sessionId = deps.config.publicDemoMode ? getSessionIdFromRequest(request) : null;
    if (deps.config.publicDemoMode && !sessionId) {
      return { projects: [] };
    }
    return { projects: deps.projectRepo.listProjects(sessionId) };
  });

  // Retrieve project details, revisions, active revision, and latest job
  app.get("/api/projects/:id", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: { code: "INVALID_PROJECT_ID", message: "Project ID must be a valid UUID." },
      });
    }

    if (!isProjectOwnedByRequest(params.data.id, request)) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    recoverIfOrphanedRenderingJob(params.data.id);
    const details = deps.projectRepo.getProjectDetails(params.data.id);
    if (!details) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    return details;
  });

  function getRevisionInputPath(projectId: string, revisionNumber: number): string | null {
    const revRecord = deps.projectRepo.getRevisionRecord(projectId, revisionNumber);
    if (!revRecord) return null;
    return path.join(
      revRecord.isOriginal
        ? deps.config.storage.originalsDir
        : deps.config.storage.previewsDir,
      revRecord.storageRelPath,
    );
  }

  async function planWithProjectContext(projectId: string, commandText: string, pacing?: z.infer<typeof PacingSchema>) {
    const details = deps.projectRepo.getProjectDetails(projectId);
    if (!details) return null;

    const transcript = deps.projectRepo.getVideoTranscript(details.project.sourceVideoId);
    const previousCommands = deps.projectRepo.getRecentProjectCommands(projectId);
    const activeMeta = details.activeRevision.metadata;

    const context = {
      metadata: activeMeta,
      timelineMap: details.activeRevision.timelineMap,
      transcript,
      previousCommands,
      activeRevisionNumber: details.activeRevision.revisionNumber,
    };
    const provider = commandText === SPEECH_CLEANUP_COMMAND ? null : deps.projectRepo.getProjectAiProvider(projectId);
    const mode = getPlannerMode();
    const remoteAllowed = !deps.config.publicDemoMode || process.env.ALLOW_PUBLIC_LLM === "true";
    const providerAvailable = remoteAllowed && (provider === "claude" ? mode.claudeConfigured : Boolean(mode.openrouterConfigured));
    let plan = provider && providerAvailable
      ? await planEditCommand(commandText, context, provider === "claude" ? { provider: "claude" } : { provider: "openrouter", freeModel: provider === "nemotron-free" ? "nvidia/nemotron-3-ultra-550b-a55b:free" : "openrouter/free" })
      : planEditCommandDeterministically(commandText, context);
    if (provider && !providerAvailable) {
      plan = { ...plan, warnings: [...(plan.warnings ?? []), "The selected provider is unavailable; this plan used local processing."] };
    }
    if (provider && plan.provider === "deterministic" && plan.status !== "clarification_needed") {
      plan = { ...plan, status: "proposal", warnings: [...(plan.warnings ?? []), ...(providerAvailable ? ["This request used the local planner; the selected AI was not needed or did not respond."] : [])] };
    }
    if (plan.provider !== "deterministic" && plan.status !== "clarification_needed") {
      // Never trust model-supplied candidate lists to describe different operations.
      const cuts = plan.operations.filter((op) => op.type === "cut_segment");
      plan = { ...plan, status: "proposal", proposedCuts: cuts.map((cut) => ({ startMs: cut.startMs, endMs: cut.endMs, reason: "Suggested by AI; listen before removing", confidence: "medium" as const })), estimatedDurationSec: undefined };
    }

    // Resolve pauses before review: render-time detection would otherwise remove
    // ranges the creator never saw and could override an excluded candidate.
    const silence = plan.operations.find((op) => op.type === "remove_silence");
    // Preserve the selected amount of breathing room on both sides of a detected pause.
    if (silence && pacing) {
      const settings = { tight: { minSilenceMs: 450, paddingMs: 90 }, balanced: { minSilenceMs: 650, paddingMs: 200 }, relaxed: { minSilenceMs: 1050, paddingMs: 400 } } as const;
      Object.assign(silence, settings[pacing]);
    }
    if (silence && plan.status !== "clarification_needed") {
      if (!transcript || transcript.status !== "completed") {
        plan = { ...plan, status: "proposal", requiresTranscript: true };
      } else {
        const inputPath = getRevisionInputPath(projectId, details.activeRevision.revisionNumber);
        if (!inputPath) throw new Error("Unable to analyze the current video revision.");
        const durationMs = durationSecToMs(activeMeta.durationSec);
        const intervals = await detectSilenceIntervalsMs(inputPath, durationMs, silence.silenceThresholdDb, silence.minSilenceMs);
        const speech = transcript.segments.flatMap((segment) => {
          const words = segment.words?.length ? segment.words.map((word) => ({ startMs: word.startMs, endMs: word.endMs })) : [{ startMs: Math.round(segment.start * 1000), endMs: Math.round(segment.end * 1000) }];
          return words.flatMap((word) => details.activeRevision.timelineMap.flatMap((part) => {
            const start = Math.max(word.startMs, part.sourceStartMs);
            const end = Math.min(word.endMs, part.sourceEndMs);
            return end > start ? [{ startMs: part.outputStartMs + start - part.sourceStartMs, endMs: part.outputStartMs + end - part.sourceStartMs }] : [];
          }));
        });
        const existingCuts = plan.operations.filter((op) => op.type === "cut_segment");
        const pauses = resolvePauseCandidates(intervals, speech, existingCuts, silence.paddingMs);
        const otherOps = plan.operations.filter((op) => op.type !== "remove_silence");
        const pauseOps: EditOperation[] = pauses.map((range) => ({ type: "cut_segment", ...range }));
        const pauseCuts = pauses.map((range) => ({ ...range, reason: "Low-volume pause; listen before removing", confidence: "medium" as const }));
        const operations = [...otherOps, ...pauseOps];
        plan = {
          ...plan,
          status: operations.length ? "proposal" : "clarification_needed",
          operations,
          proposedCuts: [...(plan.proposedCuts ?? []), ...pauseCuts],
          explanation: operations.length ? "Review the proposed cuts and other edits before applying." : "No reviewable pauses were found. Try specifying a range.",
          clarification: operations.length ? undefined : "No reviewable pauses were found. Try specifying a range.",
          estimatedDurationSec: undefined,
          warnings: [...(plan.warnings ?? []), "Low-volume audio can include speech. Listen to each proposed pause before applying."],
        };
      }
    }

    const shortSectionWarning = shortKeptSegmentsWarning(plan.operations, durationSecToMs(activeMeta.durationSec));
    if (shortSectionWarning) plan = { ...plan, warnings: [...(plan.warnings ?? []), shortSectionWarning] };
    return { details, plan: { ...plan, baseRevisionNumber: details.activeRevision.revisionNumber } };
  }

  app.post("/api/projects/:id/cut-audition", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success || !isProjectOwnedByRequest(params.data.id, request)) {
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    }
    const details = deps.projectRepo.getProjectDetails(params.data.id);
    if (!details) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    const revision = details.activeRevision;
    const body = z.object({
      revision: z.number().int().nonnegative(), startMs: z.number().int().nonnegative(), endMs: z.number().int().positive(),
    }).safeParse(request.body);
    if (!body.success || body.data.startMs >= body.data.endMs || body.data.endMs > durationSecToMs(revision.metadata.durationSec)) {
      return reply.code(400).send({ error: { code: "INVALID_RANGE", message: "Choose a cut inside the current video." } });
    }
    if (revision.revisionNumber !== body.data.revision) {
      return reply.code(409).send({ error: { code: "STALE_REVISION", message: "Review the cut on the current revision." } });
    }
    const input = getRevisionInputPath(params.data.id, revision.revisionNumber);
    if (!input) return reply.code(404).send({ error: { code: "MEDIA_MISSING", message: "Revision media unavailable." } });
    const sessionId = getSessionIdFromRequest(request);
    if (deps.concurrencyGuard && !deps.concurrencyGuard.tryAcquireRender(sessionId, deps.config.publicDemoMode)) {
      return reply.code(429).send({ error: { code: "DEMO_BUSY", message: "The renderer is busy. Try the preview again shortly." } });
    }
    const output = path.join(deps.config.storage.tmpDir, `audition-${randomUUID()}.mp4`);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once("close", cancel);
    try {
      await renderCutAudition(input, output, revision.metadata, body.data, controller.signal);
      return reply.header("Cache-Control", "private, no-store").type("video/mp4").send(await readFile(output));
    } catch (error) {
      request.log.warn(error, "Cut audition failed");
      return reply.code(422).send({ error: { code: "AUDITION_FAILED", message: "Could not preview this join. You can still listen to the original." } });
    } finally {
      reply.raw.off("close", cancel);
      deps.concurrencyGuard?.releaseRender(sessionId, deps.config.publicDemoMode);
      await rm(output, { force: true });
    }
  });

  app.get("/api/projects/:id/ai-connection", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success || !isProjectOwnedByRequest(params.data.id, request) || !deps.projectRepo.getProjectDetails(params.data.id)) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    const mode = getPlannerMode();
    const allowed = !deps.config.publicDemoMode || process.env.ALLOW_PUBLIC_LLM === "true";
    return { provider: deps.projectRepo.getProjectAiProvider(params.data.id) ?? "local", claudeAvailable: allowed && mode.claudeConfigured, openrouterAvailable: allowed && Boolean(mode.openrouterConfigured) };
  });

  app.put("/api/projects/:id/ai-connection", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success || !isProjectOwnedByRequest(params.data.id, request) || !deps.projectRepo.getProjectDetails(params.data.id)) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    const body = z.object({ provider: z.enum(["local", "claude", "openrouter-free", "nemotron-free"]), consent: z.boolean().optional() }).safeParse(request.body);
    if (!body.success || (body.data.provider !== "local" && body.data.consent !== true)) return reply.code(400).send({ error: { code: "CONSENT_REQUIRED", message: "Explicit project consent is required to connect an AI provider." } });
    const mode = getPlannerMode();
    const allowed = !deps.config.publicDemoMode || process.env.ALLOW_PUBLIC_LLM === "true";
    const claudeAvailable = allowed && mode.claudeConfigured;
    const openrouterAvailable = allowed && Boolean(mode.openrouterConfigured);
    if ((body.data.provider === "claude" && !claudeAvailable) || ((body.data.provider === "openrouter-free" || body.data.provider === "nemotron-free") && !openrouterAvailable)) return reply.code(409).send({ error: { code: "PROVIDER_UNAVAILABLE", message: "The selected provider is not configured on this server." } });
    deps.projectRepo.setProjectAiProvider(params.data.id, body.data.provider === "local" ? null : body.data.provider);
    return { provider: body.data.provider, claudeAvailable, openrouterAvailable };
  });

  // External tools can describe typed edits, but this endpoint never applies them.
  app.post("/api/projects/:id/external-plan", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success || !isProjectOwnedByRequest(params.data.id, request)) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    const details = deps.projectRepo.getProjectDetails(params.data.id);
    if (!details) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    const body = z.object({ baseRevisionNumber: z.number().int().nonnegative(), operations: z.array(EditOperationSchema).min(1).max(100), explanation: z.string().max(500).optional() }).strict().safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: { code: "INVALID_PLAN", message: "Provide the current revision and 1–100 valid edit operations." } });
    if (body.data.baseRevisionNumber !== details.activeRevision.revisionNumber) return reply.code(409).send({ error: { code: "STALE_REVISION", message: "The project changed. Generate a plan for the current revision." } });
    if (body.data.operations.some((op) => op.type === "remove_silence" || op.type === "undo")) return reply.code(400).send({ error: { code: "INVALID_PLAN", message: "External plans must use explicit cut ranges; undo and automatic silence removal are unavailable here." } });
    const durationMs = durationSecToMs(details.activeRevision.metadata.durationSec);
    const cuts = body.data.operations.filter((op) => op.type === "cut_segment");
    if (cuts.some((cut) => cut.endMs > durationMs)) return reply.code(400).send({ error: { code: "TIMESTAMP_OUT_OF_RANGE", message: "A cut extends beyond the current video." } });
    try {
      const nonCuts = body.data.operations.filter((op) => op.type !== "cut_segment");
      if (nonCuts.length) validateOperationsSequence(nonCuts, details.activeRevision.metadata);
    } catch (error) {
      return reply.code(400).send({ error: { code: error instanceof EditValidationError ? error.code : "INVALID_PLAN", message: error instanceof EditValidationError ? error.message : "Invalid editing operations." } });
    }
    return {
      status: "proposal", provider: "external", baseRevisionNumber: body.data.baseRevisionNumber,
      operations: body.data.operations,
      proposedCuts: cuts.map((cut) => ({ startMs: cut.startMs, endMs: cut.endMs, reason: "External suggestion; listen before removing", confidence: "medium" })),
      explanation: body.data.explanation || "Review every proposed change before applying.",
      warnings: ["This plan came from an external tool. Check each change before applying.", ...([shortKeptSegmentsWarning(body.data.operations, durationMs)].filter((warning): warning is string => warning !== null))],
    };
  });

  app.get("/api/projects/:id/captions", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success || !isProjectOwnedByRequest(params.data.id, request) || !deps.projectRepo.getProjectDetails(params.data.id)) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    return { corrections: deps.projectRepo.getCaptionCorrections(params.data.id) };
  });

  app.put("/api/projects/:id/captions", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success || !isProjectOwnedByRequest(params.data.id, request)) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    const details = deps.projectRepo.getProjectDetails(params.data.id);
    if (!details) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } });
    const body = CaptionCorrectionSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: { code: "INVALID_CAPTION", message: "Enter a caption of 1 to 120 characters on one line." } });
    const transcript = deps.projectRepo.getVideoTranscript(details.project.sourceVideoId);
    const word = transcript?.status === "completed" ? transcript.segments[body.data.segmentIndex]?.words?.[body.data.wordIndex] : undefined;
    if (!word || word.word !== body.data.originalText || word.startMs !== body.data.sourceStartMs || word.endMs !== body.data.sourceEndMs) return reply.code(409).send({ error: { code: "TRANSCRIPT_CHANGED", message: "The transcript changed. Reload the project before editing this caption." } });
    deps.projectRepo.saveCaptionCorrection(params.data.id, body.data);
    return { correction: body.data };
  });

  // Preview command plan without rendering
  app.post("/api/projects/:id/plan", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: { code: "INVALID_PROJECT_ID", message: "Project ID must be a valid UUID." },
      });
    }

    const body = PlanBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: { code: "INVALID_REQUEST", message: "Command text is required." },
      });
    }

    if (!isProjectOwnedByRequest(params.data.id, request)) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    const result = await planWithProjectContext(params.data.id, body.data.command, body.data.pacing);
    if (!result) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    return result.plan;
  });

  // Apply one or more validated operations (or plan & apply a natural language command)
  app.post("/api/projects/:id/edits", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: { code: "INVALID_PROJECT_ID", message: "Project ID must be a valid UUID." },
      });
    }

    const body = ApplyEditsBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: {
          code: "INVALID_REQUEST",
          message: body.error.issues[0]?.message || "Invalid edit request payload.",
        },
      });
    }

    const projectId = params.data.id;
    if (!isProjectOwnedByRequest(projectId, request)) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    const details = deps.projectRepo.getProjectDetails(projectId);
    if (!details) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    if (activeProjectLocks.has(projectId) || details.project.status === "rendering") {
      return reply.code(409).send({
        error: {
          code: "PROJECT_BUSY",
          message: "Another edit or export job is currently rendering for this project.",
        },
      });
    }

    if (body.data.expectedRevisionNumber !== undefined && body.data.expectedRevisionNumber !== details.activeRevision.revisionNumber) {
      return reply.code(409).send({ error: { code: "STALE_REVISION", message: "This project changed since this plan was created. Review a new plan before applying." } });
    }

    if (body.data.operations?.some((operation) => operation.type === "remove_silence")) {
      return reply.code(400).send({ error: { code: "REVIEW_REQUIRED", message: "Plan and review individual pause cuts before applying them." } });
    }

    let operations: EditOperation[];
    let planExplanation = "";
    const commandText = body.data.command?.trim() || null;

    if (body.data.operations && body.data.operations.length > 0) {
      operations = body.data.operations;
      planExplanation = operations.map(describeOperation).join(" → ");
    } else {
      const planned = await planWithProjectContext(projectId, commandText!, body.data.pacing);
      const current = deps.projectRepo.getProjectDetails(projectId);
      if (!planned || !current || current.activeRevision.revisionNumber !== planned.details.activeRevision.revisionNumber || activeProjectLocks.has(projectId) || current.project.status === "rendering") {
        return reply.code(409).send({ error: { code: "STALE_REVISION", message: "The project changed while planning. Review a new plan before applying." } });
      }
      const plan = planned!.plan;
      if (plan.status === "clarification_needed") {
        return reply.code(422).send({
          error: {
            code: "CLARIFICATION_NEEDED",
            message: plan.clarification || plan.explanation,
          },
          plan,
        });
      }
      if (plan.status === "proposal") {
        return reply.code(200).send({
          proposed: true,
          plan,
        });
      }
      operations = plan.operations;
      planExplanation = plan.explanation;
    }

    // Handle standalone undo command
    if (operations.length === 1 && operations[0]?.type === "undo") {
      return performUndo(projectId, reply);
    }

    // Validate full operation sequence synchronously before queuing async FFmpeg job
    let executableOps: ExecutableEditOperation[];
    try {
      const cutOps = operations.filter(
        (o): o is Extract<EditOperation, { type: "cut_segment" }> =>
          o.type === "cut_segment",
      );
      if (cutOps.length > 1) {
        const durationMs = durationSecToMs(details.activeRevision.metadata.durationSec);
        for (const cut of cutOps) {
          if (cut.endMs > durationMs) {
            throw new EditValidationError(
              `Cut end ${(cut.endMs / 1000).toFixed(2)}s exceeds video duration (${(durationMs / 1000).toFixed(2)}s).`,
              "TIMESTAMP_OUT_OF_RANGE",
            );
          }
        }
        const nonCuts = operations.filter((o) => o.type !== "cut_segment");
        if (nonCuts.length > 0) {
          validateOperationsSequence(nonCuts, details.activeRevision.metadata);
        }
        executableOps = operations.filter(
          (o): o is ExecutableEditOperation => o.type !== "undo",
        );
      } else {
        executableOps = validateOperationsSequence(
          operations,
          details.activeRevision.metadata,
        );
      }
    } catch (err) {
      const message =
        err instanceof EditValidationError
          ? err.message
          : "Invalid editing operation parameters.";
      const code =
        err instanceof EditValidationError ? err.code : "INVALID_EDIT_OPERATION";
      return reply.code(400).send({
        error: { code, message },
      });
    }

    const activeRevRecord = deps.projectRepo.getRevisionRecord(
      projectId,
      details.activeRevision.revisionNumber,
    );
    if (!activeRevRecord) {
      return reply.code(500).send({
        error: {
          code: "ACTIVE_REVISION_MISSING",
          message: "Active project revision record could not be loaded.",
        },
      });
    }

    const sessionId = deps.config.publicDemoMode ? getSessionIdFromRequest(request) : null;
    if (
      deps.concurrencyGuard &&
      !deps.concurrencyGuard.tryAcquireRender(sessionId, deps.config.publicDemoMode)
    ) {
      return reply.code(429).send({
        error: {
          code: "DEMO_BUSY",
          message: "Demo server is busy rendering another video. Please try again in a few seconds.",
        },
      });
    }

    activeProjectLocks.add(projectId);
    const job = deps.projectRepo.createRenderJob({
      projectId,
      kind: "edit",
      operations: executableOps,
      commandText,
    });
    const abortController = new AbortController();
    activeJobControllers.set(job.id, abortController);

    const inputPath = path.join(
      activeRevRecord.isOriginal
        ? deps.config.storage.originalsDir
        : deps.config.storage.previewsDir,
      activeRevRecord.storageRelPath,
    );

    const nextRevisionNumber = deps.projectRepo.getNextRevisionNumber(projectId);
    const outputRelPath = `${projectId}_rev${nextRevisionNumber}.mp4`;
    const outputPath = path.join(deps.config.storage.previewsDir, outputRelPath);

    const renderPromise = (async () => {
      try {
        deps.projectRepo.markJobRunning(job.id, "Preparing FFmpeg render");
        const result = await applyEditOperations({
          inputPath,
          outputPath,
          tmpDir: deps.config.storage.tmpDir,
          inputMetadata: activeRevRecord.revision.metadata,
          inputTimelineMap: activeRevRecord.revision.timelineMap,
          operations: executableOps,
          purpose: "preview",
          signal: abortController.signal,
          timeoutMs: deps.config.renderTimeoutMs,
          onProgress: (pct, stage) => {
            deps.projectRepo.updateJobProgress(job.id, pct, stage);
          },
        });

        deps.projectRepo.commitEditRevision({
          jobId: job.id,
          projectId,
          revisionNumber: nextRevisionNumber,
          parentRevisionNumber: activeRevRecord.revision.revisionNumber,
          storageRelPath: outputRelPath,
          operations: executableOps,
          timelineMap: result.timelineMap,
          metadata: result.metadata,
          commandText,
          summary: planExplanation || executableOps.map(describeOperation).join(" → "),
        });
      } catch (err) {
        if (abortController.signal.aborted) {
          deps.projectRepo.cancelJobPreservingRevision({
            jobId: job.id,
            projectId,
            reason: "Render cancelled by user.",
          });
          return;
        }
        const message =
          err instanceof Error ? err.message : "FFmpeg failed while rendering preview.";
        request.log.error(err, "Project edit render failed");
        deps.projectRepo.failJobPreservingRevision({
          jobId: job.id,
          projectId,
          error: message,
        });
      } finally {
        activeJobControllers.delete(job.id);
        activeProjectLocks.delete(projectId);
        deps.concurrencyGuard?.releaseRender(sessionId, deps.config.publicDemoMode);
      }
    })();

    trackBackgroundTask(renderPromise);

    const updatedProject = deps.projectRepo.findProjectById(projectId);
    return reply.code(202).send({
      job,
      project: updatedProject,
    });
  });

  // Undo last successful edit transaction
  app.post("/api/projects/:id/undo", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: { code: "INVALID_PROJECT_ID", message: "Project ID must be a valid UUID." },
      });
    }
    if (!isProjectOwnedByRequest(params.data.id, request)) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }
    return performUndo(params.data.id, reply);
  });

  // Export active project revision as downloadable MP4
  app.post("/api/projects/:id/export", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: { code: "INVALID_PROJECT_ID", message: "Project ID must be a valid UUID." },
      });
    }

    const projectId = params.data.id;
    if (!isProjectOwnedByRequest(projectId, request)) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    const details = deps.projectRepo.getProjectDetails(projectId);
    if (!details) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    const exportOptions = z.object({ includeCaptions: z.boolean().default(false) }).safeParse(request.body ?? {});
    if (!exportOptions.success) return reply.code(400).send({ error: { code: "INVALID_REQUEST", message: "Invalid export options." } });
    let captionSrt: string | undefined;
    if (exportOptions.data.includeCaptions) {
      const transcript = deps.projectRepo.getVideoTranscript(details.project.sourceVideoId);
      if (transcript?.status !== "completed") return reply.code(422).send({ error: { code: "CAPTIONS_UNAVAILABLE", message: "Transcribe the video before exporting captions." } });
      captionSrt = buildRevisionSrt(transcript, details.activeRevision.timelineMap, deps.projectRepo.getCaptionCorrections(projectId));
      if (!captionSrt) return reply.code(422).send({ error: { code: "CAPTIONS_UNAVAILABLE", message: "No timed caption words remain in this edit." } });
    }

    if (activeProjectLocks.has(projectId) || details.project.status === "rendering") {
      return reply.code(409).send({
        error: {
          code: "PROJECT_BUSY",
          message: "Another edit or export job is currently rendering for this project.",
        },
      });
    }

    const activeRevRecord = deps.projectRepo.getRevisionRecord(
      projectId,
      details.activeRevision.revisionNumber,
    );
    if (!activeRevRecord) {
      return reply.code(500).send({
        error: {
          code: "ACTIVE_REVISION_MISSING",
          message: "Active project revision record could not be loaded.",
        },
      });
    }

    const sessionId = deps.config.publicDemoMode ? getSessionIdFromRequest(request) : null;
    if (
      deps.concurrencyGuard &&
      !deps.concurrencyGuard.tryAcquireRender(sessionId, deps.config.publicDemoMode)
    ) {
      return reply.code(429).send({
        error: {
          code: "DEMO_BUSY",
          message: "Demo server is busy exporting another video. Please try again in a few seconds.",
        },
      });
    }

    activeProjectLocks.add(projectId);
    const job = deps.projectRepo.createRenderJob({
      projectId,
      kind: "export",
      operations: [],
      commandText: "Export MP4",
    });
    const abortController = new AbortController();
    activeJobControllers.set(job.id, abortController);

    const inputPath = path.join(
      activeRevRecord.isOriginal
        ? deps.config.storage.originalsDir
        : deps.config.storage.previewsDir,
      activeRevRecord.storageRelPath,
    );
    const originalRevRecord = deps.projectRepo.getRevisionRecord(projectId, 0);
    const originalInputPath = originalRevRecord
      ? path.join(deps.config.storage.originalsDir, originalRevRecord.storageRelPath)
      : undefined;
    const revisionsOperations = deps.projectRepo.getRevisionReplayChain(
      projectId,
      activeRevRecord.revision.revisionNumber,
    );
    const exportRelPath = `${projectId}_export_${job.id}.mp4`;
    const exportOutputPath = path.join(deps.config.storage.exportsDir, exportRelPath);

    const baseName = sanitizeFilename(
      details.project.sourceVideo.originalFilename.replace(/\.[^.]+$/, ""),
    );
    const downloadFilename = `${baseName}_bolcut_rev${activeRevRecord.revision.revisionNumber}.mp4`;

    const exportPromise = (async () => {
      try {
        deps.projectRepo.markJobRunning(job.id, "Preparing full-quality MP4 export");
        await exportProjectMp4({
          inputPath,
          outputPath: exportOutputPath,
          tmpDir: deps.config.storage.tmpDir,
          metadata: activeRevRecord.revision.metadata,
          originalInputPath,
          originalMetadata: originalRevRecord?.revision.metadata,
          revisionsOperations,
          captionSrt,
          signal: abortController.signal,
          onProgress: (pct, stage) => {
            deps.projectRepo.updateJobProgress(job.id, pct, stage);
          },
        });
        deps.projectRepo.completeExportJob({
          jobId: job.id,
          projectId,
          revisionNumber: activeRevRecord.revision.revisionNumber,
          storageRelPath: exportRelPath,
          downloadFilename,
        });
      } catch (err) {
        if (abortController.signal.aborted) {
          deps.projectRepo.cancelJobPreservingRevision({
            jobId: job.id,
            projectId,
            reason: "Export cancelled by user.",
          });
          return;
        }
        const message =
          err instanceof Error ? err.message : "FFmpeg failed while exporting MP4.";
        request.log.error(err, "Project MP4 export failed");
        deps.projectRepo.failJobPreservingRevision({
          jobId: job.id,
          projectId,
          error: message,
        });
      } finally {
        activeJobControllers.delete(job.id);
        activeProjectLocks.delete(projectId);
        deps.concurrencyGuard?.releaseRender(sessionId, deps.config.publicDemoMode);
      }
    })();

    trackBackgroundTask(exportPromise);

    const updatedProject = deps.projectRepo.findProjectById(projectId);
    return reply.code(202).send({
      job,
      project: updatedProject,
    });
  });

  // Poll render / export job status
  app.get("/api/projects/:id/jobs/:jobId", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = JobParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: { code: "INVALID_PARAMS", message: "Invalid projectId or jobId UUID." },
      });
    }
    if (!isProjectOwnedByRequest(params.data.id, request)) {
      return reply.code(404).send({
        error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
      });
    }

    recoverIfOrphanedRenderingJob(params.data.id);
    const jobRecord = deps.projectRepo.getJob(params.data.id, params.data.jobId);
    if (!jobRecord) {
      return reply.code(404).send({
        error: { code: "JOB_NOT_FOUND", message: "Render job not found." },
      });
    }

    const details = deps.projectRepo.getProjectDetails(params.data.id);
    return {
      job: jobRecord.job,
      project: details?.project ?? null,
      activeRevision: details?.activeRevision ?? null,
    };
  });

  // Cancel an active render or export job safely while preserving last valid revision
  app.post(
    "/api/projects/:id/jobs/:jobId/cancel",
    async (request: FastifyRequest, reply: FastifyReply) => {
      const params = JobParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: { code: "INVALID_PARAMS", message: "Invalid projectId or jobId UUID." },
        });
      }
      if (!isProjectOwnedByRequest(params.data.id, request)) {
        return reply.code(404).send({
          error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
        });
      }

      const jobRecord = deps.projectRepo.getJob(params.data.id, params.data.jobId);
      if (!jobRecord) {
        return reply.code(404).send({
          error: { code: "JOB_NOT_FOUND", message: "Render job not found." },
        });
      }

      const controller = activeJobControllers.get(params.data.jobId);
      if (controller) {
        controller.abort();
      }

      const updatedJob = deps.projectRepo.cancelJobPreservingRevision({
        jobId: params.data.jobId,
        projectId: params.data.id,
        reason: "Render cancelled by user.",
      });
      activeProjectLocks.delete(params.data.id);

      const details = deps.projectRepo.getProjectDetails(params.data.id);
      return {
        job: updatedJob?.job ?? jobRecord.job,
        project: details?.project ?? null,
        activeRevision: details?.activeRevision ?? null,
      };
    },
  );

  // Stream a project revision preview (or original if rev=0) with HTTP Range support
  app.get(
    "/api/projects/:id/revisions/:rev/media",
    async (request: FastifyRequest, reply: FastifyReply) => {
      const params = RevisionParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: { code: "INVALID_PARAMS", message: "Invalid project ID or revision number." },
        });
      }
      if (!isProjectOwnedByRequest(params.data.id, request)) {
        return reply.code(404).send({
          error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
        });
      }

      const revRecord = deps.projectRepo.getRevisionRecord(params.data.id, params.data.rev);
      if (!revRecord) {
        return reply.code(404).send({
          error: { code: "REVISION_NOT_FOUND", message: "Project revision not found." },
        });
      }

      const project = deps.projectRepo.findProjectById(params.data.id);
      const contentType = revRecord.isOriginal && project
        ? resolvePlaybackMimeType(
            project.sourceVideo.mimeType,
            project.sourceVideo.originalFilename,
          )
        : "video/mp4";

      return streamMediaFile(request, reply, {
        rootDir: revRecord.isOriginal
          ? deps.config.storage.originalsDir
          : deps.config.storage.previewsDir,
        storageRelPath: revRecord.storageRelPath,
        contentType,
        cacheControl: deps.config.publicDemoMode ? "private, no-store" : undefined,
      });
    },
  );

  // Stream or download an exported MP4 with HTTP Range support
  app.get(
    "/api/projects/:id/exports/:jobId/media",
    async (request: FastifyRequest, reply: FastifyReply) => {
      const params = JobParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: { code: "INVALID_PARAMS", message: "Invalid projectId or jobId UUID." },
        });
      }
      if (!isProjectOwnedByRequest(params.data.id, request)) {
        return reply.code(404).send({
          error: { code: "PROJECT_NOT_FOUND", message: "Project not found." },
        });
      }

      const jobRecord = deps.projectRepo.getJob(params.data.id, params.data.jobId);
      if (!jobRecord || jobRecord.job.kind !== "export" || !jobRecord.storageRelPath) {
        return reply.code(404).send({
          error: { code: "EXPORT_NOT_FOUND", message: "Exported MP4 not found." },
        });
      }

      const query = request.query as { download?: string } | undefined;
      const downloadFilename =
        query?.download === "1" || query?.download === "true"
          ? jobRecord.job.downloadFilename ?? "bolcut-export.mp4"
          : null;

      return streamMediaFile(request, reply, {
        rootDir: deps.config.storage.exportsDir,
        storageRelPath: jobRecord.storageRelPath,
        contentType: "video/mp4",
        downloadFilename,
        cacheControl: deps.config.publicDemoMode ? "private, no-store" : undefined,
      });
    },
  );
}
