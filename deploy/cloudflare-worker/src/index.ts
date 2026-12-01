interface Env {
  AI: {
    run: (model: string, input: Record<string, unknown>) => Promise<Record<string, unknown> | string>;
  };
  BOLCUT_EDGE_KV: KVNamespace;
  BOLCUT_EDGE_DB: D1Database;
  CF_EDGE_AI_SECRET?: string;
}

const WORKERS_AI_MODELS = [
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3.1-8b-instruct-fast",
  "@cf/meta/llama-3.1-8b-instruct",
];

function extractWorkersAiText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  const obj = result as Record<string, unknown>;
  if (typeof obj.response === "string") return obj.response;
  if (obj.response && typeof obj.response === "object") {
    return JSON.stringify(obj.response);
  }
  const choices = obj.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as { message?: { content?: string }; text?: string };
    if (typeof first?.message?.content === "string") return first.message.content;
    if (typeof first?.text === "string") return first.text;
  }
  const nested = obj.result as Record<string, unknown> | undefined;
  if (nested && typeof nested.response === "string") return nested.response;
  return "";
}

function timingSafeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getColo(request: Request): string {
  const cf = (request as Request & { cf?: { colo?: string } }).cf;
  return cf?.colo || "EDGE";
}

function isStaticAsset(pathname: string): boolean {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname === "/logo.png" ||
    pathname === "/favicon.ico"
  );
}

async function recordEdgeMilestone(
  env: Env,
  colo: string,
  routeKind: string,
  status: number,
  latencyMs: number,
): Promise<void> {
  try {
    await env.BOLCUT_EDGE_DB.prepare(
      "INSERT INTO edge_events (colo, route_kind, status, latency_ms, created_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(colo, routeKind, status, Math.max(0, Math.round(latencyMs)), new Date().toISOString())
      .run();
  } catch {
    // Non-fatal telemetry failure
  }
}

async function handleWorkersAiPlan(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const colo = getColo(request);
  const started = Date.now();
  const configuredSecret = env.CF_EDGE_AI_SECRET?.trim();
  if (!configuredSecret) {
    return Response.json({ error: "Workers AI edge secret not configured." }, { status: 503 });
  }

  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token || !timingSafeEquals(token, configuredSecret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: {
    model?: string;
    messages?: Array<{ role: string; content: string }>;
    max_tokens?: number;
    temperature?: number;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return Response.json({ error: "messages array is required" }, { status: 400 });
  }

  const candidateModels = body.model
    ? [body.model, ...WORKERS_AI_MODELS.filter((m) => m !== body.model)]
    : WORKERS_AI_MODELS;

  const errors: Array<{ model: string; error: string }> = [];
  for (const model of candidateModels) {
    try {
      const result = await env.AI.run(model, {
        messages: body.messages,
        max_tokens: body.max_tokens ?? 2048,
        temperature: body.temperature ?? 0.1,
      });
      const text = extractWorkersAiText(result);
      if (text.trim()) {
        ctx.waitUntil(
          Promise.all([
            recordEdgeMilestone(env, colo, "workers-ai", 200, Date.now() - started),
            env.BOLCUT_EDGE_KV.put(
              "bolcut:edge:last_ai",
              JSON.stringify({ model, colo, at: new Date().toISOString() }),
            ),
          ]),
        );
        return Response.json(
          { ok: true, model, text, colo },
          { headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      errors.push({ model, error: "empty response shape" });
    } catch (err) {
      errors.push({ model, error: err instanceof Error ? err.message : String(err) });
    }
  }

  ctx.waitUntil(recordEdgeMilestone(env, colo, "workers-ai", 502, Date.now() - started));
  return Response.json({ error: "All Workers AI models failed.", errors }, { status: 502 });
}

async function handleEdgeStatus(request: Request, env: Env): Promise<Response> {
  const colo = getColo(request);
  let lastAi: unknown = null;
  let eventCount = 0;

  try {
    const raw = await env.BOLCUT_EDGE_KV.get("bolcut:edge:last_ai");
    lastAi = raw ? JSON.parse(raw) : null;
  } catch {
    lastAi = null;
  }

  try {
    const row = await env.BOLCUT_EDGE_DB.prepare("SELECT COUNT(*) AS cnt FROM edge_events").first<{
      cnt: number;
    }>();
    eventCount = row?.cnt ?? 0;
  } catch {
    eventCount = 0;
  }

  return Response.json(
    {
      service: "bolcut-edge-gateway",
      domain: "bolcut.unideploy.in",
      colo,
      cloudflareServices: [
        "Named Tunnel (bolcut)",
        "Cloudflare Workers Edge Shield & Static Cache",
        "Cloudflare Workers AI (@cf/meta/llama-3.3-70b-instruct-fp8-fast)",
        "Cloudflare KV (BOLCUT_EDGE_KV)",
        "Cloudflare D1 (bolcut-edge-db)",
      ],
      workersAiModels: WORKERS_AI_MODELS,
      edgeEventsRecorded: eventCount,
      lastWorkersAiCall: lastAi,
    },
    {
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "X-BolCut-Edge-PoP": colo,
      },
    },
  );
}

function buildOriginOfflineHtml(colo: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="refresh" content="6" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BolCut · Edge Gateway Standby</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #F8F9FC; color: #24232B; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 520px; background: #fff; border: 1px solid #E5E4EB; border-radius: 16px; padding: 28px; box-shadow: 0 12px 32px rgba(36,35,43,0.06); }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 8px 0; line-height: 1.5; color: #545261; font-size: 14px; }
    .links { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 16px; }
    a { text-decoration: none; padding: 9px 14px; border-radius: 10px; font-size: 13px; font-weight: 600; border: 1px solid #E5E4EB; color: #24232B; }
    a.primary { background: #5B4FE9; border-color: #5B4FE9; color: #fff; }
    .meta { margin-top: 16px; font-family: monospace; font-size: 11px; color: #777582; }
  </style>
</head>
<body>
  <div class="card">
    <h1>BolCut Origin Reconnecting…</h1>
    <p>Cloudflare Edge (PoP: <strong>${colo}</strong>) is online, and the FFmpeg / Faster Whisper worker node is restarting or reconnecting. This page refreshes automatically in 6 seconds.</p>
    <div class="links">
      <a class="primary" href="https://youtu.be/Qtc3cVmY_2Y" target="_blank" rel="noreferrer">Watch YouTube Demo</a>
      <a href="https://github.com/CoderRahul01/bolcut" target="_blank" rel="noreferrer">GitHub Repo (docker compose up)</a>
    </div>
    <div class="meta">bolcut.unideploy.in · Cloudflare Edge Worker + KV + D1 + Workers AI</div>
  </div>
</body>
</html>`;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const colo = getColo(request);
    const started = Date.now();

    if (url.pathname === "/__edge-ai/plan" && request.method === "POST") {
      return handleWorkersAiPlan(request, env, ctx);
    }

    if (url.pathname === "/edge-status" && request.method === "GET") {
      return handleEdgeStatus(request, env);
    }

    const staticHit = isStaticAsset(url.pathname);
    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(
        request,
        staticHit ? { cf: { cacheEverything: true, cacheTtl: 86400 } } : undefined,
      );
    } catch {
      ctx.waitUntil(recordEdgeMilestone(env, colo, "origin-unreachable", 502, Date.now() - started));
      return new Response(buildOriginOfflineHtml(colo), {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Retry-After": "6",
          "Cache-Control": "no-store",
        },
      });
    }

    if (
      upstreamRes.status >= 520 &&
      request.headers.get("accept")?.includes("text/html")
    ) {
      ctx.waitUntil(
        recordEdgeMilestone(env, colo, "origin-5xx", upstreamRes.status, Date.now() - started),
      );
      return new Response(buildOriginOfflineHtml(colo), {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Retry-After": "6",
          "Cache-Control": "no-store",
        },
      });
    }

    // Preserve streaming body, Range headers, and Set-Cookie while attaching edge headers
    const headers = new Headers(upstreamRes.headers);
    headers.set("X-BolCut-Edge-PoP", colo);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");

    if (url.pathname.startsWith("/api/") || url.pathname === "/health") {
      headers.set("Cache-Control", "private, no-store, max-age=0");
      headers.set("Pragma", "no-cache");
    } else if (staticHit) {
      headers.set("X-BolCut-Edge-Cache", "STATIC");
    }

    if (
      url.pathname === "/health" ||
      (request.method === "POST" &&
        (url.pathname === "/api/videos" || url.pathname.endsWith("/edits")))
    ) {
      ctx.waitUntil(
        recordEdgeMilestone(
          env,
          colo,
          url.pathname === "/health" ? "health" : "media-api",
          upstreamRes.status,
          Date.now() - started,
        ),
      );
    }

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers,
    });
  },
};
