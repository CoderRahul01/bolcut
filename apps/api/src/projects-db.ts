import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { createInitialTimelineMap, durationSecToMs } from "@bolcut/editing-engine";
import {
  EditOperationSchema,
  TimelineSegmentSchema,
  TranscriptSegmentSchema,
  VideoMetadataSchema,
  type EditOperation,
  type ExecutableEditOperation,
  type Project,
  type ProjectRevision,
  type ProjectStatus,
  type RenderJob,
  type RenderJobKind,
  type RenderJobStatus,
  type TimelineSegment,
  type TranscriptSegment,
  type VideoMetadata,
  type VideoTranscript,
  type VideoTranscriptStatus,
  type CaptionCorrection,
} from "@bolcut/shared";
import { z } from "zod";
import type { VideoRepository } from "./db.js";

interface ProjectRow {
  id: string;
  session_id: string | null;
  source_video_id: string;
  active_revision_number: number;
  status: ProjectStatus;
  active_job_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface RevisionRow {
  id: string;
  project_id: string;
  revision_number: number;
  parent_revision_number: number | null;
  storage_rel_path: string;
  operations_json: string;
  timeline_map_json: string;
  metadata_json: string;
  command_text: string | null;
  summary: string;
  created_at: string;
}

interface RenderJobRow {
  id: string;
  project_id: string;
  kind: RenderJobKind;
  status: RenderJobStatus;
  target_revision_number: number | null;
  storage_rel_path: string | null;
  download_filename: string | null;
  error: string | null;
  progress_pct: number;
  progress_stage: string | null;
  operations_json: string;
  command_text: string | null;
  created_at: string;
  updated_at: string;
  caption_version: number | null;
}

interface VideoTranscriptRow {
  video_id: string;
  status: VideoTranscriptStatus;
  language: string | null;
  duration_sec: number | null;
  full_text: string;
  segments_json: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface RevisionRecord {
  revision: ProjectRevision;
  storageRelPath: string;
  isOriginal: boolean;
}

export interface RenderJobRecord {
  job: RenderJob;
  storageRelPath: string | null;
}

export class ProjectRepository {
  private readonly db: DatabaseSync;
  private readonly videoRepo: VideoRepository;

  constructor(videoRepo: VideoRepository) {
    this.videoRepo = videoRepo;
    this.db = videoRepo.getDb();
    this.initSchema();
    this.recoverInterruptedJobs();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        source_video_id TEXT NOT NULL REFERENCES videos(id),
        active_revision_number INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle',
        active_job_id TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project_revisions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        revision_number INTEGER NOT NULL,
        parent_revision_number INTEGER,
        storage_rel_path TEXT NOT NULL,
        operations_json TEXT NOT NULL,
        timeline_map_json TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        command_text TEXT,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(project_id, revision_number)
      );

      CREATE INDEX IF NOT EXISTS idx_revisions_project
        ON project_revisions (project_id, revision_number ASC);

      CREATE TABLE IF NOT EXISTS render_jobs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        target_revision_number INTEGER,
        storage_rel_path TEXT,
        download_filename TEXT,
        error TEXT,
        progress_pct INTEGER NOT NULL DEFAULT 0,
        progress_stage TEXT,
        operations_json TEXT NOT NULL,
        command_text TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_project
        ON render_jobs (project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS video_transcripts (
        video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        language TEXT,
        duration_sec REAL,
        full_text TEXT NOT NULL DEFAULT '',
        segments_json TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS caption_corrections (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        segment_index INTEGER NOT NULL, word_index INTEGER NOT NULL,
        source_start_ms INTEGER NOT NULL, source_end_ms INTEGER NOT NULL,
        original_text TEXT NOT NULL, text TEXT NOT NULL,
        PRIMARY KEY (project_id, segment_index, word_index)
      );
      CREATE TABLE IF NOT EXISTS project_ai_preferences (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const cols = this.db
      .prepare("PRAGMA table_info(render_jobs)")
      .all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has("progress_pct")) {
      this.db.exec("ALTER TABLE render_jobs ADD COLUMN progress_pct INTEGER NOT NULL DEFAULT 0");
    }
    if (!colNames.has("progress_stage")) {
      this.db.exec("ALTER TABLE render_jobs ADD COLUMN progress_stage TEXT");
    }
    if (!colNames.has("caption_version")) {
      this.db.exec("ALTER TABLE render_jobs ADD COLUMN caption_version INTEGER");
    }
    const projectCols = this.db
      .prepare("PRAGMA table_info(projects)")
      .all() as Array<{ name: string }>;
    if (!projectCols.some((c) => c.name === "session_id")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN session_id TEXT");
    }
    if (!projectCols.some((c) => c.name === "caption_version")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN caption_version INTEGER NOT NULL DEFAULT 0");
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_projects_session_id ON projects (session_id)");
  }

  private recoverInterruptedJobs(): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE render_jobs
         SET status = 'failed',
             error = COALESCE(error, 'Server restarted before render job completed.'),
             updated_at = ?
         WHERE status IN ('queued', 'running')`,
      )
      .run(now);
    this.db
      .prepare(
        `UPDATE projects
         SET status = 'idle',
             active_job_id = NULL,
             updated_at = ?
         WHERE status = 'rendering'`,
      )
      .run(now);
    this.db
      .prepare(
        `UPDATE video_transcripts
         SET status = 'failed',
             error = COALESCE(error, 'Server restarted before transcription completed.'),
             updated_at = ?
         WHERE status = 'processing'`,
      )
      .run(now);
  }

  public createProject(sourceVideoId: string, sessionId?: string | null): {
    project: Project;
    revisions: ProjectRevision[];
    activeRevision: ProjectRevision;
  } | null {
    const videoRecord = this.videoRepo.findById(sourceVideoId);
    if (!videoRecord) return null;

    const now = new Date().toISOString();
    const projectId = randomUUID();
    const revId = randomUUID();
    const initialMap = createInitialTimelineMap(
      durationSecToMs(videoRecord.asset.metadata.durationSec),
    );
    const ownerSessionId = sessionId ?? videoRecord.sessionId ?? null;

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO projects (
            id, session_id, source_video_id, active_revision_number, status, active_job_id, last_error, created_at, updated_at
          ) VALUES (?, ?, ?, 0, 'idle', NULL, NULL, ?, ?)`,
        )
        .run(projectId, ownerSessionId, sourceVideoId, now, now);

      this.db
        .prepare(
          `INSERT INTO project_revisions (
            id, project_id, revision_number, parent_revision_number,
            storage_rel_path, operations_json, timeline_map_json, metadata_json,
            command_text, summary, created_at
          ) VALUES (?, ?, 0, NULL, ?, '[]', ?, ?, NULL, 'Original upload', ?)`,
        )
        .run(
          revId,
          projectId,
          videoRecord.storageRelPath,
          JSON.stringify(initialMap),
          JSON.stringify(videoRecord.asset.metadata),
          now,
        );

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return this.getProjectDetails(projectId);
  }

  public listProjects(sessionId?: string | null): Project[] {
    const rows = sessionId
      ? (this.db
          .prepare("SELECT * FROM projects WHERE session_id = ? ORDER BY updated_at DESC")
          .all(sessionId) as unknown as ProjectRow[])
      : (this.db
          .prepare("SELECT * FROM projects ORDER BY updated_at DESC")
          .all() as unknown as ProjectRow[]);
    const projects: Project[] = [];
    for (const row of rows) {
      const mapped = this.mapProject(row);
      if (mapped) projects.push(mapped);
    }
    return projects;
  }

  public getProjectSessionId(projectId: string): string | null {
    const row = this.db
      .prepare("SELECT session_id FROM projects WHERE id = ?")
      .get(projectId) as { session_id?: string | null } | undefined;
    return row?.session_id ?? null;
  }

  public getVideoSessionId(videoId: string): string | null {
    return this.videoRepo.findById(videoId)?.sessionId ?? null;
  }

  public findProjectById(id: string): Project | null {
    const row = this.db
      .prepare("SELECT * FROM projects WHERE id = ?")
      .get(id) as unknown as ProjectRow | undefined;
    if (!row) return null;
    return this.mapProject(row);
  }

  public findLatestProjectForVideo(
    videoId: string,
    sessionId?: string | null,
  ): Project | null {
    const row = sessionId
      ? (this.db
          .prepare(
            "SELECT * FROM projects WHERE source_video_id = ? AND session_id = ? ORDER BY updated_at DESC LIMIT 1",
          )
          .get(videoId, sessionId) as unknown as ProjectRow | undefined)
      : (this.db
          .prepare(
            "SELECT * FROM projects WHERE source_video_id = ? ORDER BY updated_at DESC LIMIT 1",
          )
          .get(videoId) as unknown as ProjectRow | undefined);
    if (!row) return null;
    return this.mapProject(row);
  }

  public getProjectDetails(projectId: string): {
    project: Project;
    revisions: ProjectRevision[];
    activeRevision: ProjectRevision;
    latestJob: RenderJob | null;
  } | null {
    const project = this.findProjectById(projectId);
    if (!project) return null;

    const revRows = this.db
      .prepare("SELECT * FROM project_revisions WHERE project_id = ? ORDER BY revision_number ASC")
      .all(projectId) as unknown as RevisionRow[];

    const revisions = revRows.map((r) => this.mapRevision(r).revision);
    const activeRevision =
      revisions.find((r) => r.revisionNumber === project.activeRevisionNumber) ??
      revisions[revisions.length - 1];

    if (!activeRevision) return null;

    const latestJobRow = this.db
      .prepare("SELECT * FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(projectId) as unknown as RenderJobRow | undefined;

    const version = this.db.prepare("SELECT caption_version FROM projects WHERE id = ?").get(projectId) as unknown as { caption_version: number };
    const exportIsStale = latestJobRow?.kind === "export" && latestJobRow.status === "succeeded" &&
      (latestJobRow.target_revision_number !== project.activeRevisionNumber ||
       (latestJobRow.caption_version === null || latestJobRow.caption_version !== version.caption_version));

    return {
      project,
      revisions,
      activeRevision,
      latestJob: latestJobRow && !exportIsStale ? this.mapJob(latestJobRow).job : null,
    };
  }

  public getRevisionRecord(projectId: string, revisionNumber: number): RevisionRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM project_revisions WHERE project_id = ? AND revision_number = ?",
      )
      .get(projectId, revisionNumber) as unknown as RevisionRow | undefined;
    if (!row) return null;
    return this.mapRevision(row);
  }

  public getRevisionReplayChain(
    projectId: string,
    activeRevisionNumber: number,
  ): ExecutableEditOperation[][] {
    const rows = this.db
      .prepare(
        "SELECT * FROM project_revisions WHERE project_id = ? ORDER BY revision_number ASC",
      )
      .all(projectId) as unknown as RevisionRow[];
    const byNum = new Map<number, ProjectRevision>();
    for (const row of rows) {
      const rev = this.mapRevision(row).revision;
      byNum.set(rev.revisionNumber, rev);
    }

    const chain: ExecutableEditOperation[][] = [];
    let cursor: number | null = activeRevisionNumber;
    const seen = new Set<number>();
    while (cursor !== null && cursor > 0 && !seen.has(cursor)) {
      seen.add(cursor);
      const rev = byNum.get(cursor);
      if (!rev) break;
      const execOps = rev.operations.filter(
        (op): op is ExecutableEditOperation => op.type !== "undo",
      );
      if (execOps.length > 0) {
        chain.unshift(execOps);
      }
      cursor = rev.parentRevisionNumber;
    }
    return chain;
  }

  public getNextRevisionNumber(projectId: string): number {
    const row = this.db
      .prepare("SELECT MAX(revision_number) AS max_rev FROM project_revisions WHERE project_id = ?")
      .get(projectId) as { max_rev?: number | null } | undefined;
    return (row?.max_rev ?? 0) + 1;
  }

  public createRenderJob(params: {
    projectId: string;
    kind: RenderJobKind;
    operations: readonly EditOperation[];
    commandText: string | null;
  }): RenderJob {
    const id = randomUUID();
    const now = new Date().toISOString();

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO render_jobs (
            id, project_id, kind, status, target_revision_number,
            storage_rel_path, download_filename, error, progress_pct, progress_stage,
            operations_json, command_text, created_at, updated_at, caption_version
          ) VALUES (?, ?, ?, 'queued', NULL, NULL, NULL, NULL, 0, 'Queued', ?, ?, ?, ?, (SELECT caption_version FROM projects WHERE id = ?))`,
        )
        .run(
          id,
          params.projectId,
          params.kind,
          JSON.stringify(params.operations),
          params.commandText,
          now,
          now,
          params.projectId,
        );

      this.db
        .prepare(
          `UPDATE projects
           SET status = 'rendering', active_job_id = ?, last_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(id, now, params.projectId);

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return this.getJob(params.projectId, id)!.job;
  }

  public markJobRunning(jobId: string, stage = "Starting FFmpeg"): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE render_jobs SET status = 'running', progress_pct = 1, progress_stage = ?, updated_at = ? WHERE id = ?",
      )
      .run(stage, now, jobId);
  }

  public updateJobProgress(jobId: string, progressPct: number, progressStage: string): void {
    const now = new Date().toISOString();
    const bounded = Math.max(0, Math.min(100, Math.round(progressPct)));
    this.db
      .prepare(
        `UPDATE render_jobs
         SET progress_pct = ?, progress_stage = ?, updated_at = ?
         WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(bounded, progressStage, now, jobId);
  }

  public cancelJobPreservingRevision(params: {
    jobId: string;
    projectId: string;
    reason?: string;
  }): RenderJobRecord | null {
    const now = new Date().toISOString();
    const reason = params.reason || "Cancelled by user.";
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `UPDATE render_jobs
           SET status = 'cancelled', error = ?, progress_stage = 'Cancelled', updated_at = ?
           WHERE id = ? AND project_id = ? AND status IN ('queued', 'running')`,
        )
        .run(reason, now, params.jobId, params.projectId);

      this.db
        .prepare(
          `UPDATE projects
           SET status = 'idle', active_job_id = NULL, last_error = NULL, updated_at = ?
           WHERE id = ? AND active_job_id = ?`,
        )
        .run(now, params.projectId, params.jobId);

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return this.getJob(params.projectId, params.jobId);
  }

  public commitEditRevision(params: {
    jobId: string;
    projectId: string;
    revisionNumber: number;
    parentRevisionNumber: number;
    storageRelPath: string;
    operations: readonly EditOperation[];
    timelineMap: readonly TimelineSegment[];
    metadata: VideoMetadata;
    commandText: string | null;
    summary: string;
  }): void {
    const now = new Date().toISOString();
    const revId = randomUUID();

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO project_revisions (
            id, project_id, revision_number, parent_revision_number,
            storage_rel_path, operations_json, timeline_map_json, metadata_json,
            command_text, summary, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          revId,
          params.projectId,
          params.revisionNumber,
          params.parentRevisionNumber,
          params.storageRelPath,
          JSON.stringify(params.operations),
          JSON.stringify(params.timelineMap),
          JSON.stringify(params.metadata),
          params.commandText,
          params.summary,
          now,
        );

      this.db
        .prepare(
          `UPDATE projects
           SET active_revision_number = ?, status = 'idle', active_job_id = NULL, last_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(params.revisionNumber, now, params.projectId);

      this.db
        .prepare(
          `UPDATE render_jobs
           SET status = 'succeeded', target_revision_number = ?, progress_pct = 100, progress_stage = 'Complete', updated_at = ?
           WHERE id = ?`,
        )
        .run(params.revisionNumber, now, params.jobId);

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  public completeExportJob(params: {
    jobId: string;
    projectId: string;
    revisionNumber: number;
    storageRelPath: string;
    downloadFilename: string;
  }): void {
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `UPDATE render_jobs
           SET status = 'succeeded',
               target_revision_number = ?,
               storage_rel_path = ?,
               download_filename = ?,
               progress_pct = 100,
               progress_stage = 'Complete',
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          params.revisionNumber,
          params.storageRelPath,
          params.downloadFilename,
          now,
          params.jobId,
        );

      this.db
        .prepare(
          `UPDATE projects
           SET status = 'idle', active_job_id = NULL, last_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, params.projectId);

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  public failJobPreservingRevision(params: {
    jobId: string;
    projectId: string;
    error: string;
  }): void {
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `UPDATE render_jobs
           SET status = 'failed', error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(params.error, now, params.jobId);

      this.db
        .prepare(
          `UPDATE projects
           SET status = 'idle', active_job_id = NULL, last_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(params.error, now, params.projectId);

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  public undoRevision(projectId: string): {
    project: Project;
    revisions: ProjectRevision[];
    activeRevision: ProjectRevision;
  } | null {
    const details = this.getProjectDetails(projectId);
    if (!details) return null;

    const parentNum = details.activeRevision.parentRevisionNumber;
    if (parentNum === null) {
      return null;
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE projects
         SET active_revision_number = ?, status = 'idle', active_job_id = NULL, last_error = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(parentNum, now, projectId);

    return this.getProjectDetails(projectId);
  }

  public getJob(projectId: string, jobId: string): RenderJobRecord | null {
    const row = this.db
      .prepare("SELECT * FROM render_jobs WHERE id = ? AND project_id = ?")
      .get(jobId, projectId) as unknown as RenderJobRow | undefined;
    if (!row) return null;
    return this.mapJob(row);
  }

  public getRecentProjectCommands(projectId: string, limit = 5): string[] {
    const rows = this.db
      .prepare(
        `SELECT command_text FROM project_revisions
         WHERE project_id = ? AND command_text IS NOT NULL AND command_text != ''
         ORDER BY revision_number DESC LIMIT ?`,
      )
      .all(projectId, limit) as Array<{ command_text: string }>;
    return rows.map((r) => r.command_text).reverse();
  }

  public getVideoTranscript(videoId: string): VideoTranscript | null {
    const row = this.db
      .prepare("SELECT * FROM video_transcripts WHERE video_id = ?")
      .get(videoId) as unknown as VideoTranscriptRow | undefined;
    if (!row) return null;
    return this.mapTranscript(row);
  }

  public getCaptionCorrections(projectId: string): CaptionCorrection[] {
    return this.db.prepare(`SELECT segment_index AS segmentIndex, word_index AS wordIndex, source_start_ms AS sourceStartMs, source_end_ms AS sourceEndMs, original_text AS originalText, text FROM caption_corrections WHERE project_id = ? ORDER BY segment_index, word_index`).all(projectId) as unknown as CaptionCorrection[];
  }

  public getProjectAiProvider(projectId: string): "claude" | "openrouter-free" | "nemotron-free" | null {
    const row = this.db.prepare("SELECT provider FROM project_ai_preferences WHERE project_id = ?").get(projectId) as { provider: string } | undefined;
    return row?.provider === "claude" || row?.provider === "openrouter-free" || row?.provider === "nemotron-free" ? row.provider : null;
  }

  public setProjectAiProvider(projectId: string, provider: "claude" | "openrouter-free" | "nemotron-free" | null): void {
    if (!provider) {
      this.db.prepare("DELETE FROM project_ai_preferences WHERE project_id = ?").run(projectId);
      return;
    }
    this.db.prepare("INSERT INTO project_ai_preferences (project_id, provider, updated_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET provider = excluded.provider, updated_at = excluded.updated_at").run(projectId, provider, new Date().toISOString());
  }

  public saveCaptionCorrection(projectId: string, correction: CaptionCorrection): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare(`INSERT INTO caption_corrections (project_id, segment_index, word_index, source_start_ms, source_end_ms, original_text, text) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, segment_index, word_index) DO UPDATE SET source_start_ms = excluded.source_start_ms, source_end_ms = excluded.source_end_ms, original_text = excluded.original_text, text = excluded.text`).run(projectId, correction.segmentIndex, correction.wordIndex, correction.sourceStartMs, correction.sourceEndMs, correction.originalText, correction.text);
      this.db.prepare("UPDATE projects SET caption_version = caption_version + 1 WHERE id = ?").run(projectId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  public upsertVideoTranscriptProcessing(videoId: string): VideoTranscript {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO video_transcripts (
           video_id, status, language, duration_sec, full_text, segments_json, error, created_at, updated_at
         ) VALUES (?, 'processing', NULL, NULL, '', '[]', NULL, ?, ?)
         ON CONFLICT(video_id) DO UPDATE SET
           status = 'processing',
           error = NULL,
           updated_at = excluded.updated_at`,
      )
      .run(videoId, now, now);
    return this.getVideoTranscript(videoId)!;
  }

  public completeVideoTranscript(
    videoId: string,
    params: {
      language: string | null;
      durationSec: number | null;
      fullText: string;
      segments: TranscriptSegment[];
    },
  ): VideoTranscript {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE video_transcripts
         SET status = 'completed',
             language = ?,
             duration_sec = ?,
             full_text = ?,
             segments_json = ?,
             error = NULL,
             updated_at = ?
         WHERE video_id = ?`,
      )
      .run(
        params.language,
        params.durationSec,
        params.fullText,
        JSON.stringify(params.segments),
        now,
        videoId,
      );
    return this.getVideoTranscript(videoId)!;
  }

  public failVideoTranscript(videoId: string, error: string): VideoTranscript {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE video_transcripts
         SET status = 'failed', error = ?, updated_at = ?
         WHERE video_id = ?`,
      )
      .run(error, now, videoId);
    return this.getVideoTranscript(videoId)!;
  }

  private mapTranscript(row: VideoTranscriptRow): VideoTranscript {
    const segments = z
      .array(TranscriptSegmentSchema)
      .parse(JSON.parse(row.segments_json || "[]"));
    return {
      videoId: row.video_id,
      status: row.status,
      language: row.language,
      durationSec: row.duration_sec,
      fullText: row.full_text,
      segments,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapProject(row: ProjectRow): Project | null {
    const videoRecord = this.videoRepo.findById(row.source_video_id);
    if (!videoRecord) return null;
    return {
      id: row.id,
      sourceVideoId: row.source_video_id,
      sourceVideo: videoRecord.asset,
      activeRevisionNumber: row.active_revision_number,
      status: row.status,
      activeJobId: row.active_job_id,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapRevision(row: RevisionRow): RevisionRecord {
    const operations = z.array(EditOperationSchema).parse(JSON.parse(row.operations_json));
    const timelineMap = z
      .array(TimelineSegmentSchema)
      .parse(JSON.parse(row.timeline_map_json));
    const metadata = VideoMetadataSchema.parse(JSON.parse(row.metadata_json));

    return {
      storageRelPath: row.storage_rel_path,
      isOriginal: row.revision_number === 0,
      revision: {
        id: row.id,
        projectId: row.project_id,
        revisionNumber: row.revision_number,
        parentRevisionNumber: row.parent_revision_number,
        operations,
        timelineMap,
        metadata,
        previewMediaUrl: `/api/projects/${row.project_id}/revisions/${row.revision_number}/media`,
        commandText: row.command_text,
        summary: row.summary,
        createdAt: row.created_at,
      },
    };
  }

  private mapJob(row: RenderJobRow): RenderJobRecord {
    const operations = z.array(EditOperationSchema).parse(JSON.parse(row.operations_json));
    return {
      storageRelPath: row.storage_rel_path,
      job: {
        id: row.id,
        projectId: row.project_id,
        kind: row.kind,
        status: row.status,
        targetRevisionNumber: row.target_revision_number,
        exportMediaUrl:
          row.kind === "export" && row.status === "succeeded"
            ? `/api/projects/${row.project_id}/exports/${row.id}/media`
            : null,
        downloadFilename: row.download_filename,
        error: row.error,
        progressPct: row.progress_pct ?? 0,
        progressStage: row.progress_stage ?? null,
        operations,
        commandText: row.command_text,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    };
  }
}
