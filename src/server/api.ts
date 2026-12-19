import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AnchorClient } from "../client.js";
import type { RunStatus } from "../types.js";
import type { WorkflowRegistry } from "../workflow.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff"
};

/** The built React dashboard (web/ → dist/dashboard), found next to the compiled server or from src. */
function findDashboardDir(): string | null {
  const candidates = [resolve(__dirname, "../dashboard"), resolve(__dirname, "../../dist/dashboard")];
  return candidates.find((dir) => existsSync(join(dir, "index.html"))) ?? null;
}

async function serveDashboard(res: ServerResponse, path: string, dir: string | null): Promise<void> {
  if (!dir) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("The dashboard is not built yet. Run: npm run build:web");
    return;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(path).replace(/^\/+/, "");
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad request");
    return;
  }
  let file = resolve(dir, rel || "index.html");
  if (file !== dir && !file.startsWith(dir + sep)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    // Page paths fall back to the app; a missing file with an extension is a real 404.
    if (extname(rel)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    file = join(dir, "index.html");
  }
  const body = await readFile(file);
  res.writeHead(200, {
    "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
    "Content-Length": body.length,
    "Cache-Control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(json)
  });
  res.end(json);
}

export interface DashboardServerOptions {
  client: AnchorClient;
  registry: WorkflowRegistry;
  port?: number;
  host?: string;
}

export async function startDashboardServer(
  options: DashboardServerOptions
): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const { client, registry } = options;
  const port = options.port ?? 3100;
  const host = options.host ?? "127.0.0.1";
  const dashboardDir = findDashboardDir();

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = reqUrl.pathname;
    const method = req.method ?? "GET";

    try {
      if (method === "GET" && !path.startsWith("/api/")) {
        await serveDashboard(res, path, dashboardDir);
        return;
      }

      if (method === "GET" && path === "/api/health") {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "GET" && path === "/api/workflows") {
        sendJson(res, 200, { workflows: registry.listNames() });
        return;
      }

      if (method === "GET" && path === "/api/runs") {
        const statusParam = reqUrl.searchParams.get("status");
        const workflowParam = reqUrl.searchParams.get("workflow");
        const limitParam = reqUrl.searchParams.get("limit");
        const runs = await client.listRuns({
          status: (statusParam || undefined) as RunStatus | undefined,
          workflow: workflowParam || undefined,
          limit: limitParam ? Number(limitParam) : 100
        });
        sendJson(res, 200, { runs });
        return;
      }

      if (method === "POST" && path === "/api/runs") {
        const body = await readJsonBody(req);
        const workflow = body.workflow as string;
        if (!workflow || !registry.get(workflow)) {
          sendJson(res, 400, { error: `Unknown workflow "${workflow}"` });
          return;
        }
        const run = await client.startRun(workflow, body.input ?? {});
        sendJson(res, 201, { run });
        return;
      }

      const runMatch = /^\/api\/runs\/([^/]+)$/.exec(path);
      if (method === "GET" && runMatch) {
        const runId = decodeURIComponent(runMatch[1]);
        const timeline = await client.getRunTimeline(runId);
        if (!timeline) {
          sendJson(res, 404, { error: `Run "${runId}" not found` });
          return;
        }
        sendJson(res, 200, timeline);
        return;
      }

      const actionMatch = /^\/api\/runs\/([^/]+)\/(retry|cancel|events)$/.exec(path);
      if (method === "POST" && actionMatch) {
        const runId = decodeURIComponent(actionMatch[1]);
        const action = actionMatch[2];
        const body = await readJsonBody(req);

        if (action === "retry") {
          const run = await client.retryRun(runId);
          sendJson(res, 200, { run });
          return;
        }
        if (action === "cancel") {
          const reason = typeof body.reason === "string" ? body.reason : undefined;
          const run = await client.cancelRun(runId, reason);
          sendJson(res, 200, { run });
          return;
        }
        if (action === "events") {
          const key = body.key as string;
          if (!key || !key.trim()) {
            sendJson(res, 400, { error: "Event key is required" });
            return;
          }
          const event = await client.sendEvent(runId, key.trim(), body.payload ?? null);
          sendJson(res, 201, { event });
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => resolveListen());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    url,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      })
  };
}
