import { z } from "zod";
import type { Anchor as ProtocolAnchor, ThreadOption } from "./domain.ts";

export const OverlayDockSlotSchema = z.enum([
  "tl",
  "tc",
  "tr",
  "lt",
  "lm",
  "lb",
  "rt",
  "rm",
  "rb",
  "bl",
  "bc",
  "br",
]);
export type OverlayDockSlot = z.infer<typeof OverlayDockSlotSchema>;

export const OverlayStatusSlotSchema = z.enum([
  "tl",
  "tc",
  "tr",
  "bl",
  "bc",
  "br",
]);
export type OverlayStatusSlot = z.infer<typeof OverlayStatusSlotSchema>;

export const OverlayCompactSlotSchema = z.enum(["tc", "bc"]);
export type OverlayCompactSlot = z.infer<typeof OverlayCompactSlotSchema>;

export const OverlayActivityBarModeSchema = z.enum([
  "sweep",
  "pulse",
  "calm",
  "off",
]);
export type OverlayActivityBarMode = z.infer<
  typeof OverlayActivityBarModeSchema
>;

export const OverlayStatusVisibilitySchema = z.enum([
  "visible",
  "active",
  "tucked",
  "hidden",
]);
export type OverlayStatusVisibility = z.infer<
  typeof OverlayStatusVisibilitySchema
>;

export const OverlayCommentModeSchema = z.enum(["note", "ask"]);
export type OverlayCommentMode = z.infer<typeof OverlayCommentModeSchema>;

const OverlayDesktopPrefsShape = {
  statusSlot: OverlayStatusSlotSchema.optional(),
  statusVisibility: OverlayStatusVisibilitySchema.optional(),
  attachToFrame: z.boolean().optional(),
};

export const OverlayPreferencesSchema = z.object({
  desktop: z
    .object({
      dockSlot: OverlayDockSlotSchema.optional(),
      ...OverlayDesktopPrefsShape,
    })
    .optional(),
  compact: z
    .object({
      dockSlot: OverlayCompactSlotSchema.optional(),
      statusSlot: OverlayCompactSlotSchema.optional(),
      statusVisibility: OverlayStatusVisibilitySchema.optional(),
    })
    .optional(),
  activityBar: OverlayActivityBarModeSchema.optional(),
  defaultCommentMode: OverlayCommentModeSchema.optional(),
  closeThreadOnSend: z.boolean().optional(),
  quickReactions: z
    .array(z.string().trim().min(1).max(16))
    .max(2)
    .readonly()
    .optional(),
  staleRunMinutes: z.number().int().min(0).max(120).optional(),
});
export type OverlayPreferences = z.infer<typeof OverlayPreferencesSchema>;

export const OverlayPreferencesPatchSchema = OverlayPreferencesSchema.extend({
  desktop: z
    .object({
      dockSlot: OverlayDockSlotSchema.nullable().optional(),
      ...OverlayDesktopPrefsShape,
    })
    .optional(),
});
export type OverlayPreferencesPatch = z.infer<
  typeof OverlayPreferencesPatchSchema
>;

export const PinOffsetSchema = z.object({ dx: z.number(), dy: z.number() });
export type PinOffset = z.infer<typeof PinOffsetSchema>;

export const RelBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  offsetY: z.number().optional(),
  pxHeight: z.number().nonnegative().optional(),
});
export type RelBox = z.infer<typeof RelBoxSchema>;

const AnchorRouteShape = {
  route: z.string().optional(),
  pageId: z.string().optional(),
};
const AnchorScrollShape = {
  ...AnchorRouteShape,
  scrollY: z.number().optional(),
};

export const OverlayAnchorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    quote: z.string(),
    prefix: z.string(),
    suffix: z.string(),
    occurrence: z.number().int().nonnegative().default(0),
    selector: z.string(),
    line: z.number().int().optional(),
    ...AnchorScrollShape,
  }),
  z.object({
    kind: z.literal("element"),
    selector: z.string(),
    label: z.string(),
    pinOffset: PinOffsetSchema.optional(),
    ...AnchorScrollShape,
  }),
  z.object({
    kind: z.literal("region"),
    hostSelector: z.string(),
    label: z.string().optional(),
    relBox: RelBoxSchema,
    pinOffset: PinOffsetSchema.optional(),
    ...AnchorScrollShape,
  }),
  z.object({ kind: z.literal("page"), ...AnchorRouteShape }),
]);
export type OverlayAnchor = z.infer<typeof OverlayAnchorSchema>;

export const OverlayAttachmentSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["image", "drawing", "file"]),
  mimeType: z.string().min(1),
  fileName: z.string().min(1),
  filePath: z.string().min(1),
  bytes: z.number().int().nonnegative().optional(),
  width: z.number().nonnegative().default(0),
  height: z.number().nonnegative().default(0),
  scene: z.unknown().optional(),
});
export type OverlayAttachment = z.infer<typeof OverlayAttachmentSchema>;

export interface SourceRef {
  label: string;
  url?: string;
  path?: string;
}

export interface StepRef {
  title: string;
  status: "pending" | "running" | "done" | "error";
  detail?: string;
}

export const OverlayNoteSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().positive().optional(),
  revision: z.number().int().positive().optional(),
  anchor: OverlayAnchorSchema,
  text: z.string(),
  draft: z.boolean(),
  attachments: z.array(OverlayAttachmentSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  submittedIn: z.string().optional(),
});
export type OverlayNote = z.infer<typeof OverlayNoteSchema>;

export const DeliveryStateSchema = z.enum([
  "waking",
  "delivered",
  "wake_unavailable",
  "wake_failed",
]);
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;

export const DeliveryReceiptSchema = z.object({
  state: DeliveryStateSchema,
  harness: z.string().optional(),
  reason: z.string().optional(),
  fallbackPrompt: z.string().optional(),
  updatedAt: z.string(),
});
export type DeliveryReceipt = z.infer<typeof DeliveryReceiptSchema>;

export interface OverlayThreadMessage {
  id: string;
  author: "reviewer" | "agent";
  markdown: string;
  reactions?: string[];
  html?: string;
  tsx?: string;
  selectedOptionId?: string;
  attachments: OverlayAttachment[];
  sources?: SourceRef[];
  steps?: StepRef[];
  delivery?: DeliveryReceipt;
  createdAt: string;
}

export interface OverlayThread {
  id: string;
  seq?: number;
  revision?: number;
  anchor: OverlayAnchor;
  title?: string;
  options?: ThreadOption[];
  messages: OverlayThreadMessage[];
  totalMessageCount?: number;
  hasOlderMessages?: boolean;
  includeInReview: boolean;
  lastSentAt?: string;
  resolvedAt?: string;
  resolved: boolean;
  unread: boolean;
  acknowledgedAt?: string;
  acknowledgedMessageId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NoteOutcome {
  noteId: string;
  result: "changed" | "answered" | "unchanged";
  text: string;
}

export interface FileDiffSummary {
  path: string;
  added: number;
  removed: number;
}

export type ReplyOutcome = "updated" | "new_artifact" | "replied" | "done";

export interface ReplyCard {
  id: string;
  submissionId: string;
  outcome: ReplyOutcome;
  summary: string;
  nextArtifactId?: string;
  nextArtifactUrl?: string;
  notes?: NoteOutcome[];
  files?: FileDiffSummary[];
  sources?: SourceRef[];
  steps?: StepRef[];
  createdAt: string;
}

export interface OverlaySubmission {
  id: string;
  eventId: string;
  summary: string;
  intent?: string;
  noteIds: string[];
  threadIds: string[];
  inputs: Record<string, unknown>;
  attachments?: OverlayAttachment[];
  delivery?: DeliveryReceipt;
  createdAt: string;
  reply?: ReplyCard;
}

export const InputDescriptorSchema = z.object({
  label: z.string().default(""),
  options: z.record(z.string()).optional(),
  emptyText: z.string().optional(),
  kind: z.enum(["decision", "checklist", "text", "question"]).optional(),
  pageId: z.string().optional(),
});
export type InputDescriptor = z.infer<typeof InputDescriptorSchema>;

export const LiveRunStateSchema = z.enum(["running", "done", "error"]);
export type LiveRunState = z.infer<typeof LiveRunStateSchema>;

export const LiveRunStepSchema = z.object({
  text: z.string(),
  at: z.string(),
  status: LiveRunStateSchema.optional(),
});
export type LiveRunStep = z.infer<typeof LiveRunStepSchema>;

export const LiveRunSchema = z.object({
  runId: z.string().min(1),
  label: z.string(),
  state: LiveRunStateSchema,
  startedAt: z.string(),
  updatedAt: z.string(),
  steps: z.array(LiveRunStepSchema),
});
export type LiveRun = z.infer<typeof LiveRunSchema>;

export const StatusLineSchema = z.object({
  targetId: z.string().min(1),
  text: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  state: LiveRunStateSchema.optional(),
});
export type StatusLine = z.infer<typeof StatusLineSchema>;

export const TargetStatusUpdateInputSchema = z
  .object({
    text: z.string().nullable().optional(),
    runId: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    state: LiveRunStateSchema.optional(),
    threadId: z.string().min(1).optional(),
    pruneCompleted: z.boolean().optional(),
    guardUnansweredThread: z.boolean().optional(),
  })
  .refine((data) => data.text !== undefined || data.state !== undefined, {
    message: "Provide text or state.",
  });
export type TargetStatusUpdateInput = z.input<
  typeof TargetStatusUpdateInputSchema
>;

export interface TargetStatusUpdateResult {
  readonly status?: StatusLine;
  readonly runs: Record<string, LiveRun>;
  readonly warning?: string;
}

export interface FeedbackState {
  artifactId: string;
  lastEventId: number;
  nextSeq?: number;
  notes: OverlayNote[];
  threads: OverlayThread[];
  submissions: OverlaySubmission[];
  inputs: Record<string, unknown>;
  inputMeta?: Record<string, InputDescriptor>;
  status?: StatusLine;
  runs?: Record<string, LiveRun>;
}

export const ThreadExtraSchema = z.object({
  seq: z.number().int().positive().optional(),
  includeInReview: z.boolean().optional(),
  lastSentAt: z.string().optional(),
  resolvedAt: z.string().optional(),
  anchor: OverlayAnchorSchema.optional(),
  acknowledgedAt: z.string().optional(),
  acknowledgedMessageId: z.string().optional(),
  messageDeliveries: z.record(DeliveryReceiptSchema).optional(),
});
export type ThreadExtra = z.infer<typeof ThreadExtraSchema>;

export const SubmissionExtraSchema = z.object({
  eventId: z.string(),
  noteIds: z.array(z.string()),
  threadIds: z.array(z.string()),
  inputs: z.record(z.unknown()),
  delivery: DeliveryReceiptSchema.optional(),
});
export type SubmissionExtra = z.infer<typeof SubmissionExtraSchema>;

export const AssetMetaSchema = z.object({
  kind: z.enum(["image", "drawing", "file"]),
  fileName: z.string(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  scene: z.unknown().optional(),
});
export type AssetMeta = z.infer<typeof AssetMetaSchema>;

export const OverlaySidecarSchema = z.object({
  lastEventId: z.number().int().nonnegative().default(0),
  nextSeq: z.number().int().positive().default(1),
  notes: z.array(OverlayNoteSchema).default([]),
  inputs: z.record(z.unknown()).default({}),
  inputMeta: z.record(InputDescriptorSchema).default({}),
  threadExtras: z.record(ThreadExtraSchema).default({}),
  submissionExtras: z.record(SubmissionExtraSchema).default({}),
  assetMeta: z.record(AssetMetaSchema).default({}),
  status: StatusLineSchema.optional(),
  runs: z.record(LiveRunSchema).optional(),
  seenRevision: z.number().int().positive().optional(),
  seenPages: z.record(z.number().int().positive()).optional(),
});
export type OverlaySidecar = z.infer<typeof OverlaySidecarSchema>;

export const TargetSeenRequestSchema = z
  .object({
    revision: z.number().int().positive().optional(),
    pageId: z.string().min(1).optional(),
    pageRevision: z.number().int().positive().optional(),
    pages: z.record(z.number().int().positive()).optional(),
  })
  .refine(
    (data) =>
      data.revision !== undefined ||
      (data.pageId !== undefined && data.pageRevision !== undefined) ||
      (data.pages !== undefined && Object.keys(data.pages).length > 0),
    { message: "Provide revision, pageId + pageRevision, or pages." },
  );
export type TargetSeenRequest = z.infer<typeof TargetSeenRequestSchema>;

export function applyPinOffsetToAnchor(
  anchor: OverlayAnchor,
  pinOffset: PinOffset,
): OverlayAnchor {
  return anchor.kind === "element" || anchor.kind === "region"
    ? { ...anchor, pinOffset }
    : anchor;
}

export function overlayAnchorToProtocol(
  anchor: OverlayAnchor,
  normalizeRoute?: (route: string | undefined) => string | undefined,
): ProtocolAnchor {
  const route = normalizeRoute ? normalizeRoute(anchor.route) : anchor.route;
  const shared = {
    ...(route ? { route } : {}),
    ...(anchor.pageId ? { pageId: anchor.pageId } : {}),
  };
  if (anchor.kind === "text") {
    return {
      type: "text",
      quote: anchor.quote,
      prefix: anchor.prefix,
      suffix: anchor.suffix,
      selector: anchor.selector,
      ...shared,
    };
  }
  if (anchor.kind === "element") {
    return { type: "element", selector: anchor.selector, ...shared };
  }
  if (anchor.kind === "region") {
    const { x, y, w: width, h: height, offsetY, pxHeight } = anchor.relBox;
    return {
      type: "region",
      selector: anchor.hostSelector,
      rect: {
        x,
        y,
        width,
        height,
        ...(typeof offsetY === "number" ? { offsetY } : {}),
        ...(typeof pxHeight === "number" ? { pxHeight } : {}),
      },
      ...shared,
    };
  }
  return { type: "page", ...shared };
}

function protocolRectToRelBox(rect: ProtocolAnchor["rect"]): RelBox {
  const safe = rect ?? { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: safe.x,
    y: safe.y,
    w: safe.width,
    h: safe.height,
    ...(typeof safe.offsetY === "number" ? { offsetY: safe.offsetY } : {}),
    ...(typeof safe.pxHeight === "number" ? { pxHeight: safe.pxHeight } : {}),
  };
}

function protocolAnchorShared(
  anchor: ProtocolAnchor,
  fallback?: { route?: string; pageId?: string },
  normalizeRoute?: (route: string | undefined) => string | undefined,
): { route?: string; pageId?: string } {
  const rawRoute = normalizeRoute ? normalizeRoute(anchor.route) : anchor.route;
  const route = rawRoute ?? fallback?.route;
  const pageId = anchor.pageId ?? fallback?.pageId;
  return {
    ...(route ? { route } : {}),
    ...(pageId ? { pageId } : {}),
  };
}

function protocolTextAnchorToOverlay(
  anchor: ProtocolAnchor,
  shared: { route?: string; pageId?: string },
): OverlayAnchor {
  return {
    kind: "text",
    quote: anchor.quote ?? "",
    prefix: anchor.prefix ?? "",
    suffix: anchor.suffix ?? "",
    occurrence: 0,
    selector: anchor.selector ?? "",
    ...shared,
  };
}

export function protocolAnchorToOverlay(
  anchor: ProtocolAnchor,
  fallback?: { route?: string; pageId?: string },
  normalizeRoute?: (route: string | undefined) => string | undefined,
): OverlayAnchor {
  const shared = protocolAnchorShared(anchor, fallback, normalizeRoute);
  if (anchor.type === "text") {
    return protocolTextAnchorToOverlay(anchor, shared);
  }
  if (anchor.type === "region") {
    return {
      kind: "region",
      hostSelector: anchor.selector ?? "",
      relBox: protocolRectToRelBox(anchor.rect),
      ...shared,
    };
  }
  if (anchor.type === "element") {
    return {
      kind: "element",
      selector: anchor.selector ?? "",
      label: anchor.selector ?? "Element",
      ...shared,
    };
  }
  return { kind: "page", ...shared };
}
