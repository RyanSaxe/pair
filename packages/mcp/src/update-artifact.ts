import { deriveLiveness } from "@ryansaxe/pair-protocol";
import type { Artifact, Collection } from "@ryansaxe/pair-protocol";
import { updateTargetStatus } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  findCollectionForArtifact,
  upsertCollectionPage,
} from "./collection-tools.ts";
import {
  buildArtifactUrls,
  buildTargetUrls,
  formatWakeResultFields,
  resolveBaseUrl,
  validateArtifactContent,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { withToolLifecycle } from "./tool-registry.ts";
import { UpdateArtifactToolInputSchema } from "./tool-schemas.ts";
import type {
  CreateToolHandlersOptions,
  PairToolHandlers,
  UpdateArtifactResult,
} from "./tool-schemas.ts";

function resolveUpdatableArtifact(
  hub: PairServerHandle,
  input: z.output<typeof UpdateArtifactToolInputSchema>,
): Artifact {
  let existing = hub.store.getArtifact(input.id);
  if (!existing && input.collectionId) {
    const col = hub.store.getCollection(input.collectionId);
    const pageKey = input.pageId ?? input.id;
    const match = col?.pages.find((p) => p.id === pageKey);
    if (match) existing = hub.store.getArtifact(match.artifactId);
  }
  if (!existing) throw new Error(`Artifact "${input.id}" not found.`);
  if (existing.kind === "url") {
    throw new Error(
      `Cannot update artifact "${existing.id}" with update_artifact because it is a live URL proxy (kind: "url") created by attach_url.`,
    );
  }
  return existing;
}

function writeArtifactRevisionAndBroadcast(options: {
  readonly hub: PairServerHandle;
  readonly artifactId: string;
  readonly content: string;
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
  readonly collection?: Collection;
}): Artifact {
  const { hub, artifactId, content, input, collection } = options;
  const added = hub.store.addRevision(artifactId, {
    content,
    data: input.data,
    summary: input.summary,
    title: input.title,
    kind: input.kind,
    round: input.round ?? collection?.round,
  });
  if (!added) throw new Error(`Artifact "${artifactId}" not found.`);
  if (!hub.store.isPluginManagedPageArtifact(added.id)) {
    hub.indexDb.upsertDocument(hub.store.buildArtifactSearchDocument(added));
  }
  const liveness = deriveLiveness({
    archived: added.archived,
    lease: added.lease,
  });
  hub.sse.broadcast("artifact:updated", {
    artifact: added,
    revision: added.revisions[added.revisions.length - 1],
    liveness,
  });
  if (!collection) {
    updateTargetStatus(hub, added.id, {
      text: "Updated artifact",
      state: "done",
      runId: "main",
    });
  }
  return added;
}

function resolveArtifactUpdateDataUrl(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly artifactId: string;
  readonly linked?: { readonly collectionId: string; readonly pageId: string };
}): string {
  const baseUrl = resolveBaseUrl(options.handlerOptions);
  if (options.linked) {
    const cid = encodeURIComponent(options.linked.collectionId);
    const pid = encodeURIComponent(options.linked.pageId);
    return `${baseUrl}/s/${cid}/p/${pid}/data.json`;
  }
  return `${baseUrl}/a/${encodeURIComponent(options.artifactId)}/data.json`;
}

function formatUpdateArtifactResult(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly updated: Artifact;
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly linked?: { readonly collectionId: string; readonly pageId: string };
  readonly takenOverFrom?: string;
  readonly warnings: readonly string[];
  readonly dataOnly?: boolean;
}): UpdateArtifactResult {
  const { handlerOptions, leases, updated, urls, linked, warnings, dataOnly } =
    options;
  const latest = updated.revisions[updated.revisions.length - 1];
  return {
    id: updated.id,
    revision: updated.currentRevision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    revisionUrl: `${urls.url}?rev=${updated.currentRevision}`,
    ...(latest?.dataPath
      ? {
          dataUrl: resolveArtifactUpdateDataUrl({
            handlerOptions,
            artifactId: updated.id,
            linked,
          }),
        }
      : {}),
    createdAt: latest?.createdAt ?? updated.updatedAt,
    ...(dataOnly ? { updatedAt: updated.updatedAt, dataOnly: true } : {}),
    ...(linked
      ? { collectionId: linked.collectionId, pageId: linked.pageId }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...formatWakeResultFields(leases, options.takenOverFrom),
  };
}

function runDataOnlyArtifactUpdate(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly existing: Artifact;
  readonly linked: {
    readonly collection: Collection;
    readonly pageId: string;
  } | null;
  readonly data: unknown;
}): UpdateArtifactResult {
  const { handlerOptions, leases, existing, linked, data } = options;
  const { hub } = handlerOptions;
  const updated = hub.store.updateArtifactData(existing.id, data);
  if (!updated) throw new Error(`Artifact "${existing.id}" not found.`);
  hub.sse.broadcast("artifact:data-updated", {
    targetId: existing.id,
    artifactId: existing.id,
    revision: updated.currentRevision,
    updatedAt: updated.updatedAt,
  });
  if (linked) {
    hub.sse.broadcast("artifact:data-updated", {
      targetId: linked.collection.id,
      artifactId: existing.id,
      pageId: linked.pageId,
      revision: updated.currentRevision,
      updatedAt: updated.updatedAt,
    });
  }
  const claim = leases.claimTarget(linked ? linked.collection.id : updated.id);
  const pageHref = linked
    ? (linked.collection.pages.find((p) => p.id === linked.pageId)?.href ??
      `/s/${encodeURIComponent(linked.collection.id)}/p/${encodeURIComponent(linked.pageId)}`)
    : undefined;
  const urls = pageHref
    ? buildTargetUrls(handlerOptions, pageHref)
    : buildArtifactUrls(handlerOptions, updated.id);
  return formatUpdateArtifactResult({
    handlerOptions,
    leases,
    updated: hub.store.getArtifact(updated.id) ?? updated,
    urls,
    ...(linked
      ? {
          linked: { collectionId: linked.collection.id, pageId: linked.pageId },
        }
      : {}),
    takenOverFrom: claim.takenOverFrom,
    warnings: [],
    dataOnly: true,
  });
}

async function runContentArtifactUpdate(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly existing: Artifact;
  readonly linked: {
    readonly collection: Collection;
    readonly pageId: string;
  } | null;
  readonly content: string;
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
}): Promise<UpdateArtifactResult> {
  const { handlerOptions, leases, existing, linked, content, input } = options;
  const { hub } = handlerOptions;
  const nextKind = input.kind ?? existing.kind;
  const warnings = await validateArtifactContent({
    hub,
    kind: nextKind,
    content,
    status: input.status,
    pageId: linked?.pageId ?? input.pageId,
  });
  if (linked && nextKind !== "url") {
    const synced = await upsertCollectionPage({
      hub,
      leases,
      collection: linked.collection,
      pageId: linked.pageId,
      artifactId: existing.id,
      title: input.title ?? existing.title,
      kind: nextKind,
      content,
      data: input.data,
      summary: input.summary,
      round: input.round,
      status: input.status,
      writeArtifact: (activeCollection) =>
        writeArtifactRevisionAndBroadcast({
          hub,
          artifactId: existing.id,
          content,
          input,
          collection: activeCollection,
        }),
    });
    return formatUpdateArtifactResult({
      handlerOptions,
      leases,
      updated: synced.artifact ?? existing,
      urls: buildTargetUrls(handlerOptions, synced.href),
      linked: {
        collectionId: synced.collection.id,
        pageId: synced.pageId,
      },
      takenOverFrom: synced.takenOverFrom,
      warnings,
    });
  }
  const added = writeArtifactRevisionAndBroadcast({
    hub,
    artifactId: existing.id,
    content,
    input,
  });
  const claim = leases.claimTarget(added.id);
  const updated = hub.store.getArtifact(added.id) ?? added;
  return formatUpdateArtifactResult({
    handlerOptions,
    leases,
    updated,
    urls: buildArtifactUrls(handlerOptions, updated.id),
    takenOverFrom: claim.takenOverFrom,
    warnings,
  });
}

export function buildUpdateArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["update_artifact"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: UpdateArtifactToolInputSchema,
    afterTool: {
      tool: "update_artifact",
      targetId: (_input, res) => res.collectionId ?? res.id,
    },
    run: async (input): Promise<UpdateArtifactResult> => {
      const existing = resolveUpdatableArtifact(hub, input);
      const linked = findCollectionForArtifact({
        hub,
        artifactId: existing.id,
        collectionId: input.collectionId,
        pageId: input.pageId,
      });
      if (input.content === undefined) {
        if (input.data === undefined) {
          throw new Error(
            'update_artifact requires at least one of "content" or "data".',
          );
        }
        return runDataOnlyArtifactUpdate({
          handlerOptions: options,
          leases,
          existing,
          linked,
          data: input.data,
        });
      }
      return runContentArtifactUpdate({
        handlerOptions: options,
        leases,
        existing,
        linked,
        content: input.content,
        input,
      });
    },
  });
}
