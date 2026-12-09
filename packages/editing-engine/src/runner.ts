import { spawn } from "node:child_process";

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export class ProcessExecutionError extends Error {
  public readonly exitCode: number | null;
  public readonly stderr: string;
  public readonly cancelled: boolean;

  constructor(
    message: string,
    exitCode: number | null,
    stderr: string,
    cancelled = false,
  ) {
    super(message);
    this.name = "ProcessExecutionError";
    this.exitCode = exitCode;
    this.stderr = stderr;
    this.cancelled = cancelled;
  }
}

/**
 * Executes a native binary with an explicit argument array and shell: false.
 */
export function spawnProcess(
  command: string,
  args: readonly string[],
  options: {
    timeoutMs?: number;
    signal?: AbortSignal;
    cwd?: string;
    onStdoutLine?: (line: string) => void;
  } = {},
): Promise<ProcessResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;

  if (options.signal?.aborted) {
    return Promise.reject(
      new ProcessExecutionError(`Process '${command}' was cancelled.`, null, "", true),
    );
  }

  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      shell: false,
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stdoutBuffer = "";
    let stderr = "";
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill("SIGKILL");
      reject(
        new ProcessExecutionError(
          `Process '${command}' was cancelled.`,
          null,
          stderr,
          true,
        ),
      );
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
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
      if (options.onStdoutLine) {
        stdoutBuffer += chunk;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.length > 0) {
            options.onStdoutLine(line);
          }
        }
      }
    });

    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 2_000_000) stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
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
      cleanup();
      if (options.onStdoutLine && stdoutBuffer.length > 0) {
        options.onStdoutLine(stdoutBuffer);
      }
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
