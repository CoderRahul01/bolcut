import { randomBytes } from "node:crypto";
import path from "node:path";

export interface StoragePaths {
  dataDir: string;
  dbDir: string;
  dbFile: string;
  originalsDir: string;
  previewsDir: string;
  exportsDir: string;
  tmpDir: string;
}

export interface ApiConfig {
  port: number;
  host: string;
  corsOrigin: string;
  maxUploadBytes: number;
  maxAudioUploadBytes: number;
  maxVideoDurationSec: number | null;
  maxRecordingSec: number | null;
  publicDemoMode: boolean;
  maxConcurrentRenders: number;
  maxConcurrentTranscriptions: number;
  publicStorageQuotaBytes: number | null;
  maxVideosPerSession: number | null;
  sessionSecret: string;
  renderTimeoutMs: number;
  exportTimeoutMs: number;
  speechServiceUrl: string;
  storage: StoragePaths;
}

export function resolveStoragePaths(dataDir: string): StoragePaths {
  const root = path.resolve(dataDir);
  const dbDir = path.join(root, "db");
  return {
    dataDir: root,
    dbDir,
    dbFile: path.join(dbDir, "bolcut.sqlite"),
    originalsDir: path.join(root, "originals"),
    previewsDir: path.join(root, "previews"),
    exportsDir: path.join(root, "exports"),
    tmpDir: path.join(root, "tmp"),
  };
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig(overrides: Partial<ApiConfig> & { dataDir?: string } = {}): ApiConfig {
  const publicDemoMode =
    overrides.publicDemoMode ?? process.env.PUBLIC_DEMO_MODE === "true";
  const port = overrides.port ?? Number(process.env.API_PORT || 4000);
  const host = overrides.host ?? (process.env.API_HOST || "0.0.0.0");
  const corsOrigin =
    overrides.corsOrigin ??
    (process.env.CORS_ORIGIN || (publicDemoMode ? "same-origin" : "http://localhost:3000"));
  const defaultUploadMb = publicDemoMode ? 100 : 250;
  const maxUploadMb = parsePositiveNumber(process.env.MAX_UPLOAD_MB, defaultUploadMb);
  const maxUploadBytes = overrides.maxUploadBytes ?? maxUploadMb * 1024 * 1024;
  const maxAudioUploadMb = parsePositiveNumber(
    process.env.MAX_AUDIO_UPLOAD_MB,
    publicDemoMode ? 10 : 25,
  );
  const maxAudioUploadBytes =
    overrides.maxAudioUploadBytes ?? maxAudioUploadMb * 1024 * 1024;
  const maxVideoDurationSec =
    overrides.maxVideoDurationSec !== undefined
      ? overrides.maxVideoDurationSec
      : publicDemoMode
        ? parsePositiveNumber(process.env.MAX_VIDEO_DURATION_SEC, 240)
        : null;
  const maxRecordingSec =
    overrides.maxRecordingSec !== undefined
      ? overrides.maxRecordingSec
      : publicDemoMode
        ? parsePositiveNumber(process.env.MAX_RECORDING_SEC, 45)
        : null;
  const maxConcurrentRenders =
    overrides.maxConcurrentRenders ??
    Math.round(parsePositiveNumber(process.env.MAX_CONCURRENT_RENDERS, publicDemoMode ? 2 : 8));
  const maxConcurrentTranscriptions =
    overrides.maxConcurrentTranscriptions ??
    Math.round(
      parsePositiveNumber(process.env.MAX_CONCURRENT_TRANSCRIPTIONS, publicDemoMode ? 2 : 4),
    );
  const publicStorageQuotaBytes =
    overrides.publicStorageQuotaBytes !== undefined
      ? overrides.publicStorageQuotaBytes
      : publicDemoMode
        ? parsePositiveNumber(process.env.PUBLIC_STORAGE_QUOTA_MB, 1500) * 1024 * 1024
        : null;
  const maxVideosPerSession =
    overrides.maxVideosPerSession !== undefined
      ? overrides.maxVideosPerSession
      : publicDemoMode
        ? Math.round(parsePositiveNumber(process.env.MAX_VIDEOS_PER_SESSION, 8))
        : null;
  const sessionSecret =
    overrides.sessionSecret ??
    (process.env.SESSION_SECRET?.trim() || randomBytes(32).toString("hex"));
  const renderTimeoutMs =
    overrides.renderTimeoutMs ?? (publicDemoMode ? 180_000 : 240_000);
  const exportTimeoutMs =
    overrides.exportTimeoutMs ?? (publicDemoMode ? 240_000 : 360_000);
  const speechServiceUrl =
    overrides.speechServiceUrl ??
    (process.env.SPEECH_SERVICE_URL || "http://speech:8000");

  const defaultDataDir = process.env.DATA_DIR?.trim() || path.resolve(process.cwd(), "data");
  const storage = overrides.storage ?? resolveStoragePaths(overrides.dataDir ?? defaultDataDir);

  return {
    port,
    host,
    corsOrigin,
    maxUploadBytes,
    maxAudioUploadBytes,
    maxVideoDurationSec,
    maxRecordingSec,
    publicDemoMode,
    maxConcurrentRenders,
    maxConcurrentTranscriptions,
    publicStorageQuotaBytes,
    maxVideosPerSession,
    sessionSecret,
    renderTimeoutMs,
    exportTimeoutMs,
    speechServiceUrl,
    storage,
  };
}
