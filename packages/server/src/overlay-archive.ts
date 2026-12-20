import { deriveLiveness } from "@ryansaxe/pair-protocol";
import { readJsonBody, sendError, sendJson } from "./http-utils.ts";
import { computeArtifactLiveness } from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";

const MAX_ARCHIVE_BODY_BYTES = 16 * 1024;

function parseArchivedFlag(raw: unknown): boolean | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const value: unknown = Reflect.get(raw, "archived");
  return typeof value === "boolean" ? value : null;
}

export async function handleArchiveTarget(
  ctx: ServerRouteContext,
  targetId: string,
): Promise<void> {
  const body = await readJsonBody(ctx.req, MAX_ARCHIVE_BODY_BYTES);
  const archived = parseArchivedFlag(body);
  if (archived === null) {
    sendError(ctx.res, 400, "Request body requires boolean 'archived'.");
    return;
  }

  const artifact = ctx.store.getArtifact(targetId);
  if (artifact) {
    const updated = ctx.store.updateArtifact(targetId, { archived });
    if (!updated) {
      sendError(ctx.res, 404, "Artifact not found.");
      return;
    }
    ctx.indexDb.upsertDocument(ctx.store.buildArtifactSearchDocument(updated));
    const liveness = await computeArtifactLiveness(
      updated,
      ctx.upstreamTimeoutMs,
    );
    ctx.sse.broadcast("artifact:updated", { artifact: updated, liveness });
    sendJson(ctx.res, 200, {
      ok: true,
      artifactId: updated.id,
      archived: updated.archived,
    });
    return;
  }

  const collection = ctx.store.getCollection(targetId);
  if (!collection) {
    sendError(ctx.res, 404, "Target not found.");
    return;
  }

  const plugin = ctx.plugins.getPlugin(collection.providerId);
  if (plugin?.onUpdateCollection) {
    await plugin.onUpdateCollection({ collectionId: targetId, archived });
  } else {
    ctx.store.updateCollection(targetId, { archived });
  }
  const refreshed = ctx.store.getCollection(targetId);
  if (refreshed) {
    ctx.indexDb.upsertDocument(
      ctx.store.buildCollectionSearchDocument(refreshed),
    );
    const liveness = deriveLiveness({
      archived: refreshed.archived,
      lease: refreshed.lease,
    });
    ctx.sse.broadcast("collection:updated", {
      collectionId: refreshed.id,
      collection: refreshed,
      liveness,
    });
  }
  sendJson(ctx.res, 200, {
    ok: true,
    artifactId: targetId,
    archived: refreshed?.archived ?? archived,
  });
}
