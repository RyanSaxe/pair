import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type { Artifact, Collection } from "@ryansaxe/pair-protocol";
import {
  checkUpstreamReachable,
  computeArtifactLiveness,
  isLoopbackUrl,
  updateTargetStatus,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  createCollectionPageArtifact,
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
import {
  AttachUrlToolInputSchema,
  CreateArtifactToolInputSchema,
  ReadArtifactToolInputSchema,
  UpdateArtifactToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateArtifactResult,
  CreateToolHandlersOptions,
  PairToolHandlers,
  ReadArtifactResult,
  UpdateArtifactResult,
} from "./tool-schemas.ts";

export function buildCreateArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["create_artifact"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: CreateArtifactToolInputSchema,
    afterTool: {
      tool: "create_artifact",
      targetId: (_input, res) => res.collectionId ?? res.id,
    },
    run: async (input): Promise<CreateArtifactResult> => {
      const warnings = await validateArtifactContent({
        hub,
        kind: input.kind,
        content: input.content,
        status: input.collectionId ? input.status : "published",
      });
      if (input.collectionId) {
        return createCollectionPageArtifact({
          handlerOptions: options,
          leases,
          input,
          warnings,
        });
      }
      const lease = leases.resolveForCreate(input.lease);
      const artifact = hub.store.createArtifact({
        id: input.id,
        title: input.title,
        kind: input.kind,
        content: input.content,
        data: input.data,
        summary: input.summary,
        namespace: input.namespace,
        providerId: input.providerId,
        lease,
      });
      leases.trackOwned(artifact.id, lease);
      hub.indexDb.upsertDocument(
        hub.store.buildArtifactSearchDocument(artifact),
      );
      const liveness = deriveLiveness({
        archived: artifact.archived,
        lease: artifact.lease,
      });
      hub.sse.broadcast("artifact:updated", { artifact, liveness });
      const urls = buildArtifactUrls(options, artifact.id);
      return {
        id: artifact.id,
        revision: artifact.currentRevision,
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        href: urls.href,
        namespace: resolveNamespace(artifact.namespace, artifact.providerId),
        liveness,
        ...(warnings.length > 0 ? { warnings } : {}),
        ...formatWakeResultFields(leases),
      };
    },
  });
}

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
  readonly input: z.output<typeof UpdateArtifactToolInputSchema>;
  readonly collection?: Collection;
}): Artifact {
  const { hub, artifactId, input, collection } = options;
  const added = hub.store.addRevision(artifactId, {
    content: input.content,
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
  updateTargetStatus(hub, added.id, {
    text: "Updated artifact",
    state: "done",
    runId: "main",
  });
  return added;
}

function formatUpdateArtifactResult(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly leases: LeaseSessionManager;
  readonly updated: Artifact;
  readonly urls: { url: string; phoneUrl?: string; href: string };
  readonly linked?: { readonly collectionId: string; readonly pageId: string };
  readonly takenOverFrom?: string;
  readonly warnings: readonly string[];
}): UpdateArtifactResult {
  const { handlerOptions, leases, updated, urls, linked, warnings } = options;
  const latest = updated.revisions[updated.revisions.length - 1];
  return {
    id: updated.id,
    revision: updated.currentRevision,
    url: urls.url,
    ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
    revisionUrl: `${urls.url}?rev=${updated.currentRevision}`,
    ...(latest?.dataPath
      ? {
          dataUrl: `${resolveBaseUrl(handlerOptions)}/a/${updated.id}/data.json`,
        }
      : {}),
    createdAt: latest?.createdAt ?? updated.updatedAt,
    ...(linked
      ? { collectionId: linked.collectionId, pageId: linked.pageId }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...formatWakeResultFields(leases, options.takenOverFrom),
  };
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
      const nextKind = input.kind ?? existing.kind;
      const warnings = await validateArtifactContent({
        hub,
        kind: nextKind,
        content: input.content,
        status: input.status,
      });
      const linked = findCollectionForArtifact({
        hub,
        artifactId: existing.id,
        collectionId: input.collectionId,
        pageId: input.pageId,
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
          content: input.content,
          data: input.data,
          summary: input.summary,
          round: input.round,
          status: input.status,
          writeArtifact: (activeCollection) =>
            writeArtifactRevisionAndBroadcast({
              hub,
              artifactId: existing.id,
              input,
              collection: activeCollection,
            }),
        });
        return formatUpdateArtifactResult({
          handlerOptions: options,
          leases,
          updated: synced.artifact ?? existing,
          urls: buildTargetUrls(options, synced.href),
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
        input,
      });
      const claim = leases.claimTarget(added.id);
      const updated = hub.store.getArtifact(added.id) ?? added;
      return formatUpdateArtifactResult({
        handlerOptions: options,
        leases,
        updated,
        urls: buildArtifactUrls(options, updated.id),
        takenOverFrom: claim.takenOverFrom,
        warnings,
      });
    },
  });
}

function resolveReadableRevision(
  hub: PairServerHandle,
  artifactId: string,
  requestedRev?: number,
) {
  const artifact = hub.store.getArtifact(artifactId);
  if (!artifact) {
    throw new Error(`Artifact "${artifactId}" not found.`);
  }
  const targetRev = requestedRev ?? artifact.currentRevision;
  const revision = artifact.revisions.find((rev) => rev.number === targetRev);
  if (!revision) {
    throw new Error(
      `Revision ${targetRev} not found for artifact "${artifactId}".`,
    );
  }
  return { artifact, revision };
}

export function buildReadArtifactHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_artifact"] {
  const { hub, upstreamTimeoutMs } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReadArtifactToolInputSchema,
    leaseMode: "refresh",
    run: async (input): Promise<ReadArtifactResult> => {
      const { artifact, revision } = resolveReadableRevision(
        hub,
        input.artifactId,
        input.revision,
      );
      const read = hub.store.readRevision(artifact.id, revision.number);
      const content = revision.kind === "url" ? null : (read?.content ?? null);
      const title =
        read?.title ?? hub.store.readRevisionTitle(artifact, revision.number);
      const liveness = await computeArtifactLiveness(
        artifact,
        upstreamTimeoutMs,
      );
      const urls = buildArtifactUrls(options, artifact.id);
      return {
        artifactId: artifact.id,
        title,
        kind: revision.kind,
        revision: revision.number,
        currentRevision: artifact.currentRevision,
        content,
        ...(read?.hasData ? { data: read.data } : {}),
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        liveness,
        ...(artifact.upstreamUrl ? { upstreamUrl: artifact.upstreamUrl } : {}),
      };
    },
  });
}

export function buildAttachUrlHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["attach_url"] {
  const { hub, upstreamTimeoutMs } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: AttachUrlToolInputSchema,
    run: async (input) => {
      if (!isLoopbackUrl(input.url)) {
        throw new Error(
          `Upstream URL "${input.url}" must be a local loopback http or https address (127.0.0.1, localhost, or ::1).`,
        );
      }
      const reachable = await checkUpstreamReachable(
        input.url,
        upstreamTimeoutMs,
      );
      const lease = leases.resolveForCreate(input.lease);
      const artifact = hub.store.createArtifact({
        id: input.id,
        title: input.title,
        kind: "url",
        content: input.url,
        upstreamUrl: input.url,
        summary: input.summary,
        namespace: input.namespace,
        providerId: input.providerId,
        lease,
      });
      leases.trackOwned(artifact.id, lease);
      hub.indexDb.upsertDocument(
        hub.store.buildArtifactSearchDocument(artifact),
      );
      const liveness = deriveLiveness({
        archived: artifact.archived,
        lease: artifact.lease,
        upstreamReachable: reachable,
      });
      hub.sse.broadcast("artifact:updated", { artifact, liveness });
      const urls = buildArtifactUrls(options, artifact.id);
      return {
        id: artifact.id,
        revision: artifact.currentRevision,
        url: urls.url,
        ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
        href: urls.href,
        upstreamUrl: input.url,
        reachable,
        liveness,
        ...formatWakeResultFields(leases),
      };
    },
  });
}
