import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatOverlayThemeCss, renderArtifactHtml } from "./html.ts";
import {
  buildOverlayInjectionHtml,
  escapeHtml,
  sendError,
  sendHtml,
  sendJson,
} from "./http-utils.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import { decodeSegment } from "./routes-system.ts";

const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

let cachedHubVersion: string | null = null;

export function getHubPackageVersion(): string {
  if (cachedHubVersion !== null) return cachedHubVersion;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkgPath = path.resolve(here, "..", "package.json");
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const version = Reflect.get(parsed, "version");
      if (typeof version === "string" && version.trim().length > 0) {
        cachedHubVersion = version.trim();
        return cachedHubVersion;
      }
    }
  } catch {
    // Fall back to default version string if package.json is unavailable.
  }
  cachedHubVersion = "0.0.0-v1";
  return cachedHubVersion;
}

function isLoopbackRemoteAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return LOOPBACK_ADDRS.has(addr.trim());
}

export function handleLifecycleRoutes(ctx: ServerRouteContext): boolean {
  const { method, pathname, res } = ctx;

  if (method === "GET" && pathname === "/health") {
    const version = getHubPackageVersion();
    sendJson(res, 200, {
      ok: true,
      status: "ok",
      port: ctx.getPort(),
      uptimeMs: Date.now() - ctx.startedAtMs,
      version,
      plugins: ctx.plugins.listPluginIds(),
      fingerprint: ctx.plugins.computeFingerprint(version),
    });
    return true;
  }

  if (
    method === "POST" &&
    (pathname === "/api/system/shutdown" || pathname === "/api/system/restart")
  ) {
    if (!isLoopbackRemoteAddress(ctx.req.socket.remoteAddress)) {
      sendError(res, 403, "Shutdown is only permitted from loopback.");
      return true;
    }
    sendJson(res, 200, { ok: true, shuttingDown: true });
    setImmediate(() => {
      void ctx.requestShutdown();
    });
    return true;
  }

  return false;
}

const GENERIC_COLLECTION_RE = /^\/s\/([^/]+)$/;

export function handleGenericCollectionFallback(
  ctx: ServerRouteContext,
): boolean {
  if (ctx.method !== "GET") return false;
  const match = GENERIC_COLLECTION_RE.exec(ctx.pathname);
  if (!match) return false;
  const id = decodeSegment(match[1] ?? "");
  const collection = ctx.store.getCollection(id);
  if (!collection) return false;

  const listItems =
    collection.pages.length > 0
      ? `<ul>${collection.pages
          .map(
            (page) =>
              `<li><a href="${escapeHtml(page.href)}">${escapeHtml(page.title)}</a></li>`,
          )
          .join("")}</ul>`
      : "<p>No pages published yet.</p>";
  const content = `<main style="max-width:780px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif">
<h1>${escapeHtml(collection.title)}</h1>
${listItems}
</main>`;
  const theme = ctx.getConfig().theme;
  const liveness = deriveLiveness({
    archived: collection.archived,
    lease: collection.lease,
  });
  const overlayConfig: OverlayConfig = {
    artifactId: collection.id,
    title: collection.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(collection.id)}`,
    revision: collection.round,
    hasPrevious: collection.round > 1,
    liveness,
    namespace: resolveNamespace(collection.namespace, collection.providerId),
    themeCss: formatOverlayThemeCss(theme),
  };
  const overlayScriptTag = buildOverlayInjectionHtml(overlayConfig, {
    scriptUrl: ctx.overlayScriptUrl,
  });
  const html = renderArtifactHtml({
    content,
    title: collection.title,
    overlayScriptTag,
    hasData: false,
    theme,
  });
  sendHtml(ctx.res, 200, html);
  return true;
}
