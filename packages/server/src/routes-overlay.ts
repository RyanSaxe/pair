import { sendJson } from "./http-utils.ts";
import {
  buildSnapshotSummaries,
  handlePingRun,
  handleWakeRetry,
} from "./overlay-actions.ts";
import { handleArchiveTarget } from "./overlay-archive.ts";
import {
  buildArtifactIndexEntries,
  listEnrichedOverlayThreads,
} from "./overlay-index.ts";
import { sendOverlaySse } from "./overlay-sse.ts";
import {
  handleCreateNote,
  handleCreateSubmission,
  handleDeleteNote,
  handleGetAsset,
  handleMergeInputs,
  handleUpdateNote,
  handleUploadAsset,
} from "./overlay-submissions.ts";
import {
  handleAddOverlayThreadMessage,
  handleCreateOverlayThread,
  handleDeleteOverlayThread,
  handleUpdateOverlayThread,
} from "./overlay-threads.ts";
import { decodeSegment } from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import { buildArtifactSnapshot, buildFeedbackState } from "./target-state.ts";

const TARGET_ARTIFACTS_PREFIX = "/__pair/api/artifacts/";
const NOTE_ID_RE = /^\/notes\/([^/]+)$/;
const THREAD_ID_RE = /^\/threads\/([^/]+)$/;
const THREAD_MSG_RE = /^\/threads\/([^/]+)\/messages$/;
const CROSS_TARGET_REPLY_RE =
  /^\/__pair\/api\/threads\/([^/]+)\/([^/]+)\/reply$/;
const ASSET_ID_RE = /^\/assets\/([^/]+)$/;

function parseOverlayTargetPath(
  pathname: string,
): { targetId: string; subPath: string } | null {
  if (!pathname.startsWith(TARGET_ARTIFACTS_PREFIX)) {
    return null;
  }
  const rest = pathname.slice(TARGET_ARTIFACTS_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const targetId = decodeSegment(rest.slice(0, slash));
  const subPath = rest.slice(slash);
  return { targetId, subPath };
}

const OVERLAY_GET_HANDLERS: Readonly<
  Record<string, (ctx: ServerRouteContext, targetId: string) => void>
> = {
  "/state": (ctx, targetId) => {
    sendJson(ctx.res, 200, buildArtifactSnapshot(ctx.store, targetId));
  },
  "/feedback": (ctx, targetId) => {
    sendJson(ctx.res, 200, buildFeedbackState(ctx.store, targetId));
  },
  "/snapshots": (ctx, targetId) => {
    const pageId = ctx.url.searchParams.get("pageId") ?? undefined;
    const route = ctx.url.searchParams.get("route") ?? undefined;
    sendJson(ctx.res, 200, {
      snapshots: buildSnapshotSummaries(ctx.store, targetId, {
        pageId,
        route,
        resolvePluginSnapshots: (collection) =>
          ctx.plugins
            .getPlugin(collection.providerId)
            ?.getCollectionSnapshots?.({ collection, pageId, route }),
      }),
    });
  },
  "/events": (ctx, targetId) => {
    sendOverlaySse(ctx, targetId);
  },
};

async function handleOverlayGet(
  ctx: ServerRouteContext,
  targetId: string,
  subPath: string,
): Promise<boolean> {
  const direct = OVERLAY_GET_HANDLERS[subPath];
  if (direct) {
    direct(ctx, targetId);
    return true;
  }
  const assetMatch = ASSET_ID_RE.exec(subPath);
  if (assetMatch) {
    await handleGetAsset(ctx, targetId, decodeSegment(assetMatch[1] ?? ""));
    return true;
  }
  return false;
}

const OVERLAY_POST_HANDLERS: Readonly<
  Record<
    string,
    (ctx: ServerRouteContext, targetId: string) => Promise<void> | void
  >
> = {
  "/notes": handleCreateNote,
  "/threads": handleCreateOverlayThread,
  "/inputs": handleMergeInputs,
  "/assets": handleUploadAsset,
  "/submissions": handleCreateSubmission,
  "/wake-retry": handleWakeRetry,
  "/ping-run": handlePingRun,
  "/archive": handleArchiveTarget,
};

async function handleOverlayPost(
  ctx: ServerRouteContext,
  targetId: string,
  subPath: string,
): Promise<boolean> {
  const direct = OVERLAY_POST_HANDLERS[subPath];
  if (direct) {
    await direct(ctx, targetId);
    return true;
  }
  const msgMatch = THREAD_MSG_RE.exec(subPath);
  if (msgMatch) {
    await handleAddOverlayThreadMessage({
      ctx,
      targetId,
      threadId: decodeSegment(msgMatch[1] ?? ""),
    });
    return true;
  }
  return false;
}

async function handleOverlayPatchOrDelete(
  ctx: ServerRouteContext,
  targetId: string,
  subPath: string,
): Promise<boolean> {
  const noteMatch = NOTE_ID_RE.exec(subPath);
  if (noteMatch) {
    const noteId = decodeSegment(noteMatch[1] ?? "");
    if (ctx.method === "PATCH") {
      await handleUpdateNote(ctx, targetId, noteId);
      return true;
    }
    if (ctx.method === "DELETE") {
      handleDeleteNote(ctx, targetId, noteId);
      return true;
    }
  }
  const threadMatch = THREAD_ID_RE.exec(subPath);
  if (threadMatch) {
    const threadId = decodeSegment(threadMatch[1] ?? "");
    if (ctx.method === "PATCH") {
      await handleUpdateOverlayThread(ctx, targetId, threadId);
      return true;
    }
    if (ctx.method === "DELETE") {
      handleDeleteOverlayThread(ctx, targetId, threadId);
      return true;
    }
  }
  return false;
}

async function handleGlobalOverlayRoute(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method === "GET" && ctx.pathname === "/__pair/api/artifacts") {
    sendJson(ctx.res, 200, {
      artifacts: buildArtifactIndexEntries(ctx.store, {
        resolveKindLabel: (id) => ctx.plugins.getPlugin(id)?.kindLabel,
      }),
    });
    return true;
  }
  if (ctx.method === "GET" && ctx.pathname === "/__pair/api/threads") {
    sendJson(ctx.res, 200, { threads: listEnrichedOverlayThreads(ctx.store) });
    return true;
  }
  if (ctx.method === "POST") {
    const crossMatch = CROSS_TARGET_REPLY_RE.exec(ctx.pathname);
    if (crossMatch) {
      await handleAddOverlayThreadMessage({
        ctx,
        targetId: decodeSegment(crossMatch[1] ?? ""),
        threadId: decodeSegment(crossMatch[2] ?? ""),
        enriched: true,
      });
      return true;
    }
  }
  return false;
}

export async function handleOverlayBridgeRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (await handleGlobalOverlayRoute(ctx)) return true;
  const parsed = parseOverlayTargetPath(ctx.pathname);
  if (!parsed) return false;
  if (ctx.method === "GET") {
    return handleOverlayGet(ctx, parsed.targetId, parsed.subPath);
  }
  if (ctx.method === "POST") {
    return handleOverlayPost(ctx, parsed.targetId, parsed.subPath);
  }
  if (ctx.method === "PATCH" || ctx.method === "DELETE") {
    return handleOverlayPatchOrDelete(ctx, parsed.targetId, parsed.subPath);
  }
  return false;
}
