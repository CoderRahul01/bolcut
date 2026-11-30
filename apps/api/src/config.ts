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

export function loadConfig(overrides: Partial<ApiConfig> & { dataDir?: string } = {}): ApiConfig {
  const port = overrides.port ?? Number(process.env.API_PORT || 4000);
  const host = overrides.host ?? (process.env.API_HOST || "0.0.0.0");
  const corsOrigin = overrides.corsOrigin ?? (process.env.CORS_ORIGIN || "http://localhost:3000");
  const maxUploadMb = Number(process.env.MAX_UPLOAD_MB || 250);
  const maxUploadBytes =
    overrides.maxUploadBytes ??
    Math.max(1, Number.isFinite(maxUploadMb) ? maxUploadMb : 250) * 1024 * 1024;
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
    speechServiceUrl,
    storage,
  };
}
