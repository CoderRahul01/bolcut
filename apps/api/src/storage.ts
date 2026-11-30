import { access, constants, mkdir } from "node:fs/promises";
import type { StoragePaths } from "./config.js";

export async function ensureStorageDirectories(storage: StoragePaths): Promise<void> {
  await mkdir(storage.dbDir, { recursive: true });
  await mkdir(storage.originalsDir, { recursive: true });
  await mkdir(storage.previewsDir, { recursive: true });
  await mkdir(storage.exportsDir, { recursive: true });
  await mkdir(storage.tmpDir, { recursive: true });
}

export async function checkStorageWritable(storage: StoragePaths): Promise<boolean> {
  try {
    await Promise.all([
      access(storage.dbDir, constants.W_OK | constants.R_OK),
      access(storage.originalsDir, constants.W_OK | constants.R_OK),
      access(storage.tmpDir, constants.W_OK | constants.R_OK),
    ]);
    return true;
  } catch {
    return false;
  }
}
