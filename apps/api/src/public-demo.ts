import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { StoragePaths } from "./config.js";

export const SESSION_COOKIE_NAME = "bolcut_session";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function signSessionId(sessionId: string, secret: string): string {
  return createHmac("sha256", secret).update(sessionId).digest("base64url");
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

export function verifySignedSessionCookie(
  rawCookie: string | undefined,
  secret: string,
): string | null {
  if (!rawCookie) return null;
  const dotIdx = rawCookie.indexOf(".");
  if (dotIdx <= 0) return null;
  const sessionId = rawCookie.slice(0, dotIdx);
  const sig = rawCookie.slice(dotIdx + 1);
  if (!UUID_RE.test(sessionId) || !sig) return null;

  const expected = signSessionId(sessionId, secret);
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expectedBuf.length) return null;
  return timingSafeEqual(sigBuf, expectedBuf) ? sessionId : null;
}

export function resolveOrMintSessionId(
  request: FastifyRequest,
  reply: FastifyReply,
  secret: string,
): string {
  const cookies = parseCookies(request.headers.cookie);
  const verified = verifySignedSessionCookie(cookies[SESSION_COOKIE_NAME], secret);
  if (verified) {
    return verified;
  }

  const freshId = randomUUID();
  const signed = `${freshId}.${signSessionId(freshId, secret)}`;
  const forwardedProto = String(request.headers["x-forwarded-proto"] || "").toLowerCase();
  const isHttps = forwardedProto === "https" || request.protocol === "https";

  const cookieParts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signed)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${60 * 60 * 12}`,
  ];
  if (isHttps) {
    cookieParts.push("Secure");
  }

  const existingSetCookie = reply.getHeader("set-cookie");
  const nextValue = cookieParts.join("; ");
  if (Array.isArray(existingSetCookie)) {
    reply.header("set-cookie", [...existingSetCookie, nextValue]);
  } else if (typeof existingSetCookie === "string" && existingSetCookie.length > 0) {
    reply.header("set-cookie", [existingSetCookie, nextValue]);
  } else {
    reply.header("set-cookie", nextValue);
  }

  return freshId;
}

export function getSessionIdFromRequest(request: FastifyRequest): string | null {
  return (request as FastifyRequest & { bolcutSessionId?: string }).bolcutSessionId ?? null;
}

export function setSessionIdOnRequest(request: FastifyRequest, sessionId: string): void {
  (request as FastifyRequest & { bolcutSessionId?: string }).bolcutSessionId = sessionId;
}

/**
 * Simple bounded sliding-window rate limiter for public demo abuse protection.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  public check(key: string, maxRequests: number, windowMs: number): {
    allowed: boolean;
    retryAfterSec: number;
  } {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.buckets.get(key) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      this.buckets.set(key, recent);
      const oldest = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    recent.push(now);
    this.buckets.set(key, recent);

    if (this.buckets.size > 2000) {
      for (const [k, timestamps] of this.buckets.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1]! <= cutoff) {
          this.buckets.delete(k);
        }
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }
}

export class DemoConcurrencyGuard {
  private activeRenders = 0;
  private activeTranscriptions = 0;
  private readonly sessionRenders = new Map<string, number>();
  private readonly sessionTranscriptions = new Map<string, number>();

  constructor(
    private readonly maxGlobalRenders: number,
    private readonly maxGlobalTranscriptions: number,
  ) {}

  public tryAcquireRender(sessionId: string | null, enforcePerSession: boolean): boolean {
    if (this.activeRenders >= this.maxGlobalRenders) return false;
    if (enforcePerSession && sessionId) {
      if ((this.sessionRenders.get(sessionId) ?? 0) >= 1) return false;
      this.sessionRenders.set(sessionId, (this.sessionRenders.get(sessionId) ?? 0) + 1);
    }
    this.activeRenders += 1;
    return true;
  }

  public releaseRender(sessionId: string | null, enforcePerSession: boolean): void {
    this.activeRenders = Math.max(0, this.activeRenders - 1);
    if (enforcePerSession && sessionId) {
      const next = Math.max(0, (this.sessionRenders.get(sessionId) ?? 0) - 1);
      if (next === 0) this.sessionRenders.delete(sessionId);
      else this.sessionRenders.set(sessionId, next);
    }
  }

  public tryAcquireTranscription(
    sessionId: string | null,
    enforcePerSession: boolean,
  ): boolean {
    if (this.activeTranscriptions >= this.maxGlobalTranscriptions) return false;
    if (enforcePerSession && sessionId) {
      if ((this.sessionTranscriptions.get(sessionId) ?? 0) >= 1) return false;
      this.sessionTranscriptions.set(
        sessionId,
        (this.sessionTranscriptions.get(sessionId) ?? 0) + 1,
      );
    }
    this.activeTranscriptions += 1;
    return true;
  }

  public releaseTranscription(sessionId: string | null, enforcePerSession: boolean): void {
    this.activeTranscriptions = Math.max(0, this.activeTranscriptions - 1);
    if (enforcePerSession && sessionId) {
      const next = Math.max(0, (this.sessionTranscriptions.get(sessionId) ?? 0) - 1);
      if (next === 0) this.sessionTranscriptions.delete(sessionId);
      else this.sessionTranscriptions.set(sessionId, next);
    }
  }
}

async function dirSizeBytes(dir: string): Promise<number> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const st = await stat(path.join(dir, entry.name)).catch(() => null);
      if (st) total += st.size;
    }
    return total;
  } catch {
    return 0;
  }
}

export async function getTotalMediaStorageBytes(storage: StoragePaths): Promise<number> {
  const [orig, prev, exp, tmp] = await Promise.all([
    dirSizeBytes(storage.originalsDir),
    dirSizeBytes(storage.previewsDir),
    dirSizeBytes(storage.exportsDir),
    dirSizeBytes(storage.tmpDir),
  ]);
  return orig + prev + exp + tmp;
}

export async function cleanupStaleTmpFiles(
  tmpDir: string,
  maxAgeMs = 30 * 60 * 1000,
): Promise<number> {
  let removed = 0;
  try {
    const entries = await readdir(tmpDir, { withFileTypes: true });
    const cutoff = Date.now() - maxAgeMs;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(tmpDir, entry.name);
      const st = await stat(fullPath).catch(() => null);
      if (st && st.mtimeMs < cutoff) {
        await unlink(fullPath).catch(() => undefined);
        removed += 1;
      }
    }
  } catch {
    // Ignore missing tmp directory during startup
  }
  return removed;
}
