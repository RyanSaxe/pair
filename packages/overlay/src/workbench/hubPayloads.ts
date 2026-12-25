/**
 * Same-origin hub responses decoded with the protocol's own schemas. A record
 * that does not match is dropped, and every href is kept origin-relative.
 */
import {
  SearchDocumentSchema,
  ThreadSchema,
  type SearchHit,
  type Thread as HubThread,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  DeliveryReceipt,
  SnapshotSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readList, readStrings, toRecord } from "../lib/decode.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type {
  RemoteEnrichedThread,
  WorkbenchMessage,
} from "./workbenchModel.ts";

type HubMessage = HubThread["messages"][number] & {
  readonly delivery?: DeliveryReceipt;
};

type EnrichedHubThread = Omit<HubThread, "messages"> & {
  readonly targetTitle: string;
  readonly namespace: string;
  readonly href: string;
  readonly activeStatusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly messages: readonly HubMessage[];
};

function hasFields(
  raw: unknown,
  type: "string" | "number",
  keys: readonly string[],
): boolean {
  const rec = toRecord(raw);
  return rec !== null && keys.every((key) => typeof rec[key] === type);
}

const isEnrichedThread = (raw: unknown): raw is EnrichedHubThread =>
  ThreadSchema.safeParse(raw).success &&
  hasFields(raw, "string", ["targetTitle", "namespace", "href"]);

const isSearchHit = (raw: unknown): raw is SearchHit =>
  SearchDocumentSchema.safeParse(toRecord(raw)?.document).success &&
  hasFields(raw, "string", ["snippet"]);

const isHubEntry = (raw: unknown): raw is ArtifactIndexEntry =>
  hasFields(raw, "string", ["artifactId", "title", "url", "updatedAt"]) &&
  hasFields(raw, "number", ["revision", "unreadCount", "draftCount"]);

const isSnapshotSummary = (raw: unknown): raw is SnapshotSummary =>
  hasFields(raw, "string", ["title", "updatedAt"]) &&
  hasFields(raw, "number", ["revision"]);

export const safeHref = (href: string): string =>
  isOriginRelativeHref(href) ? href : "/";

const toMessage = (msg: HubMessage): WorkbenchMessage => ({
  id: msg.id,
  author: msg.author,
  markdown: msg.text ?? "",
  html: msg.html,
  tsx: msg.tsx,
  ack: msg.ack,
  reactions: msg.reactions,
  selectedOptionId: msg.selectedOptionId,
  delivery: msg.delivery,
  attachments: (msg.attachments ?? []).map((att) => ({
    id: att.id,
    kind: att.kind,
    mimeType: att.mimeType,
    fileName: att.name,
    filePath: att.path,
    bytes: att.bytes,
    width: 0,
    height: 0,
  })),
  createdAt: msg.createdAt,
});

export function parseEnrichedThread(raw: unknown): RemoteEnrichedThread | null {
  if (!isEnrichedThread(raw)) return null;
  return {
    id: raw.id,
    targetId: raw.targetId,
    targetTitle: raw.targetTitle,
    namespace: raw.namespace,
    href: safeHref(raw.href),
    title: raw.title,
    state: raw.state,
    anchorType: raw.anchor.type,
    anchorRoute: raw.anchor.route,
    anchorQuote: raw.anchor.quote,
    anchorLabel: raw.anchor.label,
    activeStatusText: raw.activeStatusText,
    acknowledgedMessageId: raw.acknowledgedMessageId,
    options: raw.options ?? [],
    messages: raw.messages.map(toMessage),
    updatedAt: raw.updatedAt,
  };
}

export const parseEnrichedThreads = (raw: unknown): RemoteEnrichedThread[] =>
  readList(toRecord(raw)?.threads, parseEnrichedThread);

export function parseSearchResults(raw: unknown): {
  readonly hits: readonly SearchHit[];
  readonly pinnedIds: readonly string[];
} {
  const rec = toRecord(raw);
  return {
    hits: readList(rec?.hits, (hit) => (isSearchHit(hit) ? hit : null)),
    pinnedIds: readStrings(rec?.pinnedIds),
  };
}

export const parseHubEntries = (raw: unknown): ArtifactIndexEntry[] =>
  readList(toRecord(raw)?.artifacts, (entry) =>
    isHubEntry(entry) ? { ...entry, url: safeHref(entry.url) } : null,
  );

export const parseSnapshots = (raw: unknown): SnapshotSummary[] | null => {
  const list = toRecord(raw)?.snapshots;
  return Array.isArray(list)
    ? readList(list, (row) => (isSnapshotSummary(row) ? row : null))
    : null;
};
