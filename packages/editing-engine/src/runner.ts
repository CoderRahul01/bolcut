import { spawn } from "node:child_process";

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export class ProcessExecutionError extends Error {
  public readonly exitCode: number | null;
  public readonly stderr: string;

  constructor(message: string, exitCode: number | null, stderr: string) {
    super(message);
    this.name = "ProcessExecutionError";
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

/**
 * Executes a native binary with an explicit argument array and shell: false.
 */
export function spawnProcess(
  command: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<ProcessResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;

  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(
        new ProcessExecutionError(
          `Process '${command}' timed out after ${timeoutMs}ms.`,
          null,
          stderr,
        ),
      );
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 2_000_000) stdout += chunk;
    });

    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 2_000_000) stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new ProcessExecutionError(
          `Failed to start '${command}': ${err.message}`,
          null,
          stderr,
        ),
      );
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr, exitCode: 0 });
      } else {
        const tail = stderr.trim().split(/\r?\n/).slice(-8).join("\n");
        reject(
          new ProcessExecutionError(
            `Process '${command}' exited with code ${code}: ${tail || "unknown error"}`,
            code,
            stderr,
          ),
        );
      }
    });
  });
}
