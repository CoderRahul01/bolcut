import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BinaryStatus } from "@bolcut/shared";

const execFileAsync = promisify(execFile);

export type MediaBinary = "ffmpeg" | "ffprobe";

export function getBinaryCommand(binary: MediaBinary): string {
  if (binary === "ffmpeg") {
    return process.env.FFMPEG_PATH?.trim() || "ffmpeg";
  }
  return process.env.FFPROBE_PATH?.trim() || "ffprobe";
}

async function resolveExecutablePath(cmd: string): Promise<string | null> {
  if (cmd.includes("/")) {
    return cmd;
  }
  try {
    const { stdout } = await execFileAsync("which", [cmd], {
      timeout: 3000,
    });
    const resolved = stdout.trim();
    return resolved || cmd;
  } catch {
    return cmd;
  }
}

/**
 * Checks whether native ffmpeg or ffprobe is executable without using a shell.
 */
export async function checkBinary(binary: MediaBinary): Promise<BinaryStatus> {
  const cmd = getBinaryCommand(binary);
  try {
    const { stdout } = await execFileAsync(cmd, ["-version"], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    const firstLine = stdout.split(/\r?\n/)[0]?.trim() || "available";
    const resolvedPath = await resolveExecutablePath(cmd);
    return {
      available: true,
      version: firstLine,
      path: resolvedPath,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      available: false,
      version: null,
      path: null,
      error: message,
    };
  }
}
