import { DatabaseSync } from "node:sqlite";
import { VideoMetadataSchema, type VideoAsset, type VideoMetadata } from "@bolcut/shared";

export interface StoredVideoRow {
  id: string;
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
        original_filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        storage_rel_path TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_videos_created_at ON videos (created_at DESC);
    `);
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
        original_filename,
        mime_type,
        storage_rel_path,
        size_bytes,
        metadata_json,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      params.id,
      params.originalFilename,
      params.mimeType,
      params.storageRelPath,
      params.sizeBytes,
      JSON.stringify(params.metadata),
      params.createdAt,
    );

    return {
      storageRelPath: params.storageRelPath,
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

  public list(): VideoAsset[] {
    const rows = this.db
      .prepare("SELECT * FROM videos ORDER BY created_at DESC")
      .all() as unknown as StoredVideoRow[];
    return rows.map((row) => this.mapRow(row).asset);
  }

  public findById(id: string): VideoRecord | null {
    const row = this.db
      .prepare("SELECT * FROM videos WHERE id = ?")
      .get(id) as unknown as StoredVideoRow | undefined;
    if (!row) return null;
    return this.mapRow(row);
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
