import type { Collection } from "@ryansaxe/pair-protocol";
import { z } from "zod";
import {
  PairPageSchema,
  PairRoundSchema,
  PairSessionSchema,
} from "./session-types.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";

export const StoredPairPagePointerSchema = PairPageSchema.omit({
  content: true,
  data: true,
  summary: true,
});
export type StoredPairPagePointer = z.infer<typeof StoredPairPagePointerSchema>;

export const StoredPairRoundSchema = PairRoundSchema.extend({
  pages: z.array(StoredPairPagePointerSchema).default([]),
});
export type StoredPairRound = z.infer<typeof StoredPairRoundSchema>;

/**
 * Pair's own workflow state. Title, namespace, round, lease, archive flag, and
 * timestamps live only on the core Collection record.
 */
export const StoredPairPluginStateSchema = PairSessionSchema.pick({
  phase: true,
  agreed: true,
  proposals: true,
  notifications: true,
  seenPages: true,
}).extend({ rounds: z.array(StoredPairRoundSchema).min(1) });
export type StoredPairPluginState = z.infer<typeof StoredPairPluginStateSchema>;

export function stripPageToPointer(
  page: PairPage,
  override?: { readonly artifactId?: string; readonly revision?: number },
): StoredPairPagePointer {
  return StoredPairPagePointerSchema.parse({
    ...page,
    artifactId: override?.artifactId ?? page.artifactId,
    revision: override?.revision ?? page.revision,
  });
}

export function stripSessionToPluginState(
  session: PairSession,
): StoredPairPluginState {
  return StoredPairPluginStateSchema.parse(session);
}

export function composeSession(
  collection: Collection,
  stored: StoredPairPluginState,
  rounds: readonly PairRound[],
): PairSession {
  return PairSessionSchema.parse({
    ...stored,
    rounds,
    id: collection.id,
    title: collection.title,
    namespace: collection.namespace,
    round: collection.round,
    archived: collection.archived,
    lease: collection.lease,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  });
}
