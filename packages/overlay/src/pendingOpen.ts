/** Hands an item or unsent draft across a page navigation in sessionStorage. */
import type { Anchor, Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { VALID_ATT_KINDS } from "./hostModalSpec.ts";
import {
  readEnum,
  readFiniteOr,
  readList,
  readNonEmptyString,
  readOptionalFiniteNumber,
  toRecord,
} from "./lib/decode.ts";
import {
  consumeStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "./state/storage.ts";

const openKey = (artifactId: string): string =>
  `pair-mcp:pending-open:${artifactId}`;
const draftKey = (artifactId: string): string =>
  `pair-mcp:pending-draft:${artifactId}`;

export interface PendingOpenItem {
  kind: "note" | "thread";
  id: string;
}

export function savePendingOpen(
  artifactId: string,
  item: PendingOpenItem,
): void {
  writeStorageJson("session", openKey(artifactId), item);
}

export function clearPendingOpen(artifactId: string): void {
  removeStorageKey("session", openKey(artifactId));
}

export function consumePendingOpen(artifactId: string): PendingOpenItem | null {
  const rec = toRecord(consumeStorageJson("session", openKey(artifactId)));
  if (!rec) return null;
  const id = readNonEmptyString(rec, "id");
  if ((rec.kind === "note" || rec.kind === "thread") && id) {
    return { kind: rec.kind, id };
  }
  return null;
}

export interface PendingNewDraft {
  mode: "note" | "ask";
  anchor: Anchor;
  rect: { left: number; top: number; width: number; height: number };
  draft: { text: string; attachments: Attachment[] };
  route?: string;
}

const VALID_ANCHOR_KINDS = new Set(["text", "element", "region", "page"]);

function isValidAnchor(raw: unknown): raw is Anchor {
  const rec = toRecord(raw);
  return Boolean(
    rec && typeof rec.kind === "string" && VALID_ANCHOR_KINDS.has(rec.kind),
  );
}

function parsePendingRect(raw: unknown) {
  const rec = toRecord(raw);
  if (
    !rec ||
    typeof rec.left !== "number" ||
    typeof rec.top !== "number" ||
    typeof rec.width !== "number" ||
    typeof rec.height !== "number"
  ) {
    return null;
  }
  return { left: rec.left, top: rec.top, width: rec.width, height: rec.height };
}

function parseDraftAttachment(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readNonEmptyString(rec, "id");
  const kind = readEnum(rec.kind, VALID_ATT_KINDS);
  const mimeType = readNonEmptyString(rec, "mimeType");
  const fileName = readNonEmptyString(rec, "fileName");
  const filePath = readNonEmptyString(rec, "filePath");
  if (!id || !kind || !mimeType || !fileName || !filePath) return null;
  return {
    id,
    kind,
    mimeType,
    fileName,
    filePath,
    width: readFiniteOr(rec.width, 0),
    height: readFiniteOr(rec.height, 0),
    bytes: readOptionalFiniteNumber(rec.bytes),
    scene: rec.scene,
  };
}

function parsePendingNewDraft(raw: unknown): PendingNewDraft | null {
  const rec = toRecord(raw);
  if (!rec || (rec.mode !== "note" && rec.mode !== "ask")) return null;
  const rect = parsePendingRect(rec.rect);
  const draftRec = toRecord(rec.draft);
  if (
    !isValidAnchor(rec.anchor) ||
    !rect ||
    !draftRec ||
    typeof draftRec.text !== "string" ||
    !Array.isArray(draftRec.attachments)
  ) {
    return null;
  }
  return {
    mode: rec.mode,
    anchor: rec.anchor,
    rect,
    draft: {
      text: draftRec.text,
      attachments: readList(draftRec.attachments, parseDraftAttachment),
    },
    route: typeof rec.route === "string" ? rec.route : undefined,
  };
}

export function savePendingDraft(
  artifactId: string,
  pending: PendingNewDraft,
): void {
  writeStorageJson("session", draftKey(artifactId), pending);
}

export function clearPendingDraft(artifactId: string): void {
  removeStorageKey("session", draftKey(artifactId));
}

export const consumePendingDraft = (
  artifactId: string,
): PendingNewDraft | null =>
  parsePendingNewDraft(consumeStorageJson("session", draftKey(artifactId)));
