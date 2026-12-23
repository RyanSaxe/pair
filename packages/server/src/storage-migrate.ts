import {
  AssetMetaSchema,
  type FeedbackBatch,
  InputDescriptorSchema,
  LiveRunSchema,
  type OverlayAnchor,
  OverlayNoteSchema,
  type OverlaySidecar,
  OverlaySidecarSchema,
  StatusLineSchema,
  SubmissionExtraSchema,
  ThreadExtraSchema,
} from "@ryansaxe/pair-protocol";
import type { z } from "zod";
import { normalizeAnchorRoute } from "./thread-meta.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickString(
  raw: Record<string, unknown>,
  primary: string,
  fallback: string,
): string | undefined {
  if (typeof raw[primary] === "string") return raw[primary];
  if (typeof raw[fallback] === "string") return raw[fallback];
  return undefined;
}

function intOrFallback(value: unknown, fallback: number, min: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min
    ? value
    : fallback;
}

export function normalizeOverlayAnchor(anchor: OverlayAnchor): OverlayAnchor {
  const normalizedRoute = normalizeAnchorRoute(anchor.route);
  if (normalizedRoute === anchor.route) return anchor;
  if (normalizedRoute === undefined) {
    const { route: _dropped, ...rest } = anchor;
    return rest;
  }
  return { ...anchor, route: normalizedRoute };
}

function upgradeLegacyAttachment(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const fileName = pickString(raw, "fileName", "name");
  const filePath = pickString(raw, "filePath", "path");
  return {
    ...raw,
    ...(fileName ? { fileName } : {}),
    ...(filePath ? { filePath } : {}),
    width: typeof raw.width === "number" ? raw.width : 0,
    height: typeof raw.height === "number" ? raw.height : 0,
  };
}

function upgradeLegacyNote(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const createdAt =
    typeof raw.createdAt === "string"
      ? raw.createdAt
      : new Date().toISOString();
  return {
    ...raw,
    text: typeof raw.text === "string" ? raw.text : "",
    draft: typeof raw.draft === "boolean" ? raw.draft : false,
    attachments: Array.isArray(raw.attachments)
      ? raw.attachments.map(upgradeLegacyAttachment)
      : [],
    createdAt,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : createdAt,
  };
}

function parseMap<T extends z.ZodTypeAny>(
  raw: unknown,
  schema: T,
): Record<string, z.output<T>> {
  if (!isRecord(raw)) return {};
  const out: Record<string, z.output<T>> = {};
  for (const [key, val] of Object.entries(raw)) {
    const parsed = schema.safeParse(val);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

function normalizeAnchors(sidecar: OverlaySidecar): OverlaySidecar {
  const threadExtras: OverlaySidecar["threadExtras"] = {};
  for (const [id, extra] of Object.entries(sidecar.threadExtras)) {
    threadExtras[id] = extra.anchor
      ? { ...extra, anchor: normalizeOverlayAnchor(extra.anchor) }
      : extra;
  }
  return {
    ...sidecar,
    notes: sidecar.notes.map((n) => ({
      ...n,
      anchor: normalizeOverlayAnchor(n.anchor),
    })),
    threadExtras,
  };
}

export function migrateOverlaySidecar(raw: unknown): OverlaySidecar {
  if (!isRecord(raw)) return OverlaySidecarSchema.parse({});
  const direct = OverlaySidecarSchema.safeParse(raw);
  if (direct.success) return normalizeAnchors(direct.data);

  const notes: OverlaySidecar["notes"] = [];
  for (const entry of Array.isArray(raw.notes) ? raw.notes : []) {
    const parsed = OverlayNoteSchema.safeParse(upgradeLegacyNote(entry));
    if (parsed.success) notes.push(parsed.data);
  }
  const status = StatusLineSchema.safeParse(raw.status);
  const runs = parseMap(raw.runs, LiveRunSchema);
  return normalizeAnchors({
    lastEventId: intOrFallback(raw.lastEventId, 0, 0),
    nextSeq: intOrFallback(raw.nextSeq, 1, 1),
    notes,
    inputs: isRecord(raw.inputs) ? { ...raw.inputs } : {},
    inputMeta: parseMap(raw.inputMeta, InputDescriptorSchema),
    threadExtras: parseMap(raw.threadExtras, ThreadExtraSchema),
    submissionExtras: parseMap(raw.submissionExtras, SubmissionExtraSchema),
    assetMeta: parseMap(raw.assetMeta, AssetMetaSchema),
    ...(status.success ? { status: status.data } : {}),
    ...(Object.keys(runs).length > 0 ? { runs } : {}),
  });
}

export function buildLegacyThreadLastSentMap(
  batches: readonly FeedbackBatch[],
  sidecar: OverlaySidecar,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const batch of batches) {
    for (const threadId of sidecar.submissionExtras[batch.id]?.threadIds ??
      []) {
      const prev = map.get(threadId);
      if (!prev || batch.createdAt > prev) map.set(threadId, batch.createdAt);
    }
  }
  return map;
}
