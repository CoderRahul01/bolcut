import { unlink } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VideoMetadataSchema, type VideoAsset, type VideoMetadata } from "@bolcut/shared";

export interface StoredVideoRow {
  id: string;
  session_id: string | null;
  original_filename: string;
  mime_type: string;
  storage_rel_path: string;
  size_bytes: number;
  metadata_json: string;
  created_at: string;
}

export interface VideoRecord {
  asset: VideoAsset;
  storageRelPath: string;
  sessionId: string | null;
}

export class VideoRepository {
  private readonly db: DatabaseSync;

  constructor(dbFilePath: string) {
    this.db = new DatabaseSync(dbFilePath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS videos (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        original_filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        storage_rel_path TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_videos_created_at ON videos (created_at DESC);
    `);

    const cols = this.db.prepare("PRAGMA table_info(videos)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "session_id")) {
      this.db.exec("ALTER TABLE videos ADD COLUMN session_id TEXT");
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_videos_session_id ON videos (session_id)");
  }

  public ping(): boolean {
    try {
      const row = this.db.prepare("SELECT 1 AS ok").get() as { ok?: number } | undefined;
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  public insert(params: {
    id: string;
    sessionId?: string | null;
    originalFilename: string;
    mimeType: string;
    storageRelPath: string;
    sizeBytes: number;
    metadata: VideoMetadata;
    createdAt: string;
  }): VideoRecord {
    const stmt = this.db.prepare(`
      INSERT INTO videos (
        id,
        session_id,
        original_filename,
        mime_type,
        storage_rel_path,
        size_bytes,
        metadata_json,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      params.id,
      params.sessionId ?? null,
      params.originalFilename,
      params.mimeType,
      params.storageRelPath,
      params.sizeBytes,
      JSON.stringify(params.metadata),
      params.createdAt,
    );

    return {
      storageRelPath: params.storageRelPath,
      sessionId: params.sessionId ?? null,
      asset: {
        id: params.id,
        originalFilename: params.originalFilename,
        mimeType: params.mimeType,
        sizeBytes: params.sizeBytes,
        mediaUrl: `/api/videos/${params.id}/media`,
        metadata: params.metadata,
        createdAt: params.createdAt,
      },
    };
  }

  public list(sessionId?: string | null): VideoAsset[] {
    if (sessionId) {
      const rows = this.db
        .prepare("SELECT * FROM videos WHERE session_id = ? ORDER BY created_at DESC")
        .all(sessionId) as unknown as StoredVideoRow[];
      return rows.map((row) => this.mapRow(row).asset);
    }
    const rows = this.db
      .prepare("SELECT * FROM videos ORDER BY created_at DESC")
      .all() as unknown as StoredVideoRow[];
    return rows.map((row) => this.mapRow(row).asset);
  }

  public countBySession(sessionId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM videos WHERE session_id = ?")
      .get(sessionId) as { cnt?: number } | undefined;
    return row?.cnt ?? 0;
  }

  public findById(id: string): VideoRecord | null {
    const row = this.db
      .prepare("SELECT * FROM videos WHERE id = ?")
      .get(id) as unknown as StoredVideoRow | undefined;
    if (!row) return null;
    return this.mapRow(row);
  }

  public async evictOldestVideos(
    maxAgeMs: number,
    dirs: { originalsDir: string; previewsDir: string; exportsDir: string },
    excludeSessionId?: string | null,
  ): Promise<number> {
    const cutoffIso = new Date(Date.now() - maxAgeMs).toISOString();
    const candidates = this.db
      .prepare(
        `SELECT id, session_id, storage_rel_path
         FROM videos
         WHERE created_at < ?
         ORDER BY created_at ASC
         LIMIT 20`,
      )
      .all(cutoffIso) as Array<{ id: string; session_id: string | null; storage_rel_path: string }>;

    let removed = 0;
    for (const v of candidates) {
      if (excludeSessionId && v.session_id === excludeSessionId) continue;

      const projectRows = this.db
        .prepare("SELECT id FROM projects WHERE source_video_id = ?")
        .all(v.id) as Array<{ id: string }>;

      for (const p of projectRows) {
        const revRows = this.db
          .prepare(
            "SELECT storage_rel_path, revision_number FROM project_revisions WHERE project_id = ?",
          )
          .all(p.id) as Array<{ storage_rel_path: string; revision_number: number }>;
        for (const r of revRows) {
          if (r.revision_number > 0 && r.storage_rel_path) {
            await unlink(path.join(dirs.previewsDir, r.storage_rel_path)).catch(() => undefined);
          }
        }
        const jobRows = this.db
          .prepare("SELECT storage_rel_path FROM render_jobs WHERE project_id = ? AND storage_rel_path IS NOT NULL")
          .all(p.id) as Array<{ storage_rel_path: string }>;
        for (const j of jobRows) {
          await unlink(path.join(dirs.exportsDir, j.storage_rel_path)).catch(() => undefined);
        }
        this.db.prepare("DELETE FROM projects WHERE id = ?").run(p.id);
      }

      await unlink(path.join(dirs.originalsDir, v.storage_rel_path)).catch(() => undefined);
      this.db.prepare("DELETE FROM videos WHERE id = ?").run(v.id);
      removed += 1;
    }

    return removed;
  }

  public getDb(): DatabaseSync {
    return this.db;
  }

  public close(): void {
    this.db.close();
  }

  private mapRow(row: StoredVideoRow): VideoRecord {
    const metadata = VideoMetadataSchema.parse(JSON.parse(row.metadata_json));
    return {
      storageRelPath: row.storage_rel_path,
      sessionId: row.session_id ?? null,
      asset: {
        id: row.id,
        originalFilename: row.original_filename,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        mediaUrl: `/api/videos/${row.id}/media`,
        metadata,
        createdAt: row.created_at,
      },
    };
  }
}
