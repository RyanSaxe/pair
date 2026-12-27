import { z } from "zod";
import { ThreadOptionSchema } from "./domain.ts";
import type { Anchor as ProtocolAnchor } from "./domain.ts";

export const PinOffsetSchema = z.object({
  dx: z.number(),
  dy: z.number(),
});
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

export const OverlayAnchorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    quote: z.string(),
    prefix: z.string(),
    suffix: z.string(),
    occurrence: z.number().int().nonnegative().default(0),
    selector: z.string(),
    line: z.number().int().optional(),
    route: z.string().optional(),
    pageId: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("element"),
    selector: z.string(),
    label: z.string(),
    pinOffset: PinOffsetSchema.optional(),
    route: z.string().optional(),
    pageId: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("region"),
    hostSelector: z.string(),
    label: z.string().optional(),
    relBox: RelBoxSchema,
    pinOffset: PinOffsetSchema.optional(),
    route: z.string().optional(),
    pageId: z.string().optional(),
    scrollY: z.number().optional(),
  }),
  z.object({
    kind: z.literal("page"),
    route: z.string().optional(),
    pageId: z.string().optional(),
  }),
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

export const SourceRefSchema = z.object({
  label: z.string(),
  url: z.string().optional(),
  path: z.string().optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const StepRefSchema = z.object({
  title: z.string(),
  status: z.enum(["pending", "running", "done", "error"]),
  detail: z.string().optional(),
});
export type StepRef = z.infer<typeof StepRefSchema>;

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

export const OverlayThreadMessageSchema = z.object({
  id: z.string().min(1),
  author: z.enum(["reviewer", "agent"]),
  markdown: z.string(),
  reactions: z.array(z.string()).optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  selectedOptionId: z.string().optional(),
  attachments: z.array(OverlayAttachmentSchema),
  sources: z.array(SourceRefSchema).optional(),
  steps: z.array(StepRefSchema).optional(),
  delivery: DeliveryReceiptSchema.optional(),
  createdAt: z.string(),
});
export type OverlayThreadMessage = z.infer<typeof OverlayThreadMessageSchema>;

export const OverlayThreadSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().positive().optional(),
  revision: z.number().int().positive().optional(),
  anchor: OverlayAnchorSchema,
  title: z.string().optional(),
  options: z.array(ThreadOptionSchema).optional(),
  messages: z.array(OverlayThreadMessageSchema),
  totalMessageCount: z.number().int().nonnegative().optional(),
  hasOlderMessages: z.boolean().optional(),
  includeInReview: z.boolean(),
  lastSentAt: z.string().optional(),
  resolvedAt: z.string().optional(),
  resolved: z.boolean(),
  unread: z.boolean(),
  acknowledgedAt: z.string().optional(),
  acknowledgedMessageId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OverlayThread = z.infer<typeof OverlayThreadSchema>;

export const NoteOutcomeSchema = z.object({
  noteId: z.string(),
  result: z.enum(["changed", "answered", "unchanged"]),
  text: z.string(),
});
export type NoteOutcome = z.infer<typeof NoteOutcomeSchema>;

export const FileDiffSummarySchema = z.object({
  path: z.string(),
  added: z.number(),
  removed: z.number(),
});
export type FileDiffSummary = z.infer<typeof FileDiffSummarySchema>;

export const ReplyOutcomeSchema = z.enum([
  "updated",
  "new_artifact",
  "replied",
  "done",
]);
export type ReplyOutcome = z.infer<typeof ReplyOutcomeSchema>;

export const ReplyCardSchema = z.object({
  id: z.string(),
  submissionId: z.string(),
  outcome: ReplyOutcomeSchema,
  summary: z.string(),
  nextArtifactId: z.string().optional(),
  nextArtifactUrl: z.string().optional(),
  notes: z.array(NoteOutcomeSchema).optional(),
  files: z.array(FileDiffSummarySchema).optional(),
  sources: z.array(SourceRefSchema).optional(),
  steps: z.array(StepRefSchema).optional(),
  createdAt: z.string(),
});
export type ReplyCard = z.infer<typeof ReplyCardSchema>;

export const OverlaySubmissionSchema = z.object({
  id: z.string(),
  eventId: z.string(),
  summary: z.string(),
  intent: z.string().optional(),
  noteIds: z.array(z.string()),
  threadIds: z.array(z.string()),
  inputs: z.record(z.unknown()),
  attachments: z.array(OverlayAttachmentSchema).optional(),
  delivery: DeliveryReceiptSchema.optional(),
  createdAt: z.string(),
  reply: ReplyCardSchema.optional(),
});
export type OverlaySubmission = z.infer<typeof OverlaySubmissionSchema>;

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

export const FeedbackStateSchema = z.object({
  artifactId: z.string(),
  lastEventId: z.number().int().nonnegative(),
  nextSeq: z.number().int().positive().optional(),
  notes: z.array(OverlayNoteSchema),
  threads: z.array(OverlayThreadSchema),
  submissions: z.array(OverlaySubmissionSchema),
  inputs: z.record(z.unknown()),
  inputMeta: z.record(InputDescriptorSchema).optional(),
  status: StatusLineSchema.optional(),
  runs: z.record(LiveRunSchema).optional(),
});
export type FeedbackState = z.infer<typeof FeedbackStateSchema>;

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
  if (anchor.kind === "element" || anchor.kind === "region") {
    return { ...anchor, pinOffset };
  }
  return anchor;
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
    return {
      type: "region",
      selector: anchor.hostSelector,
      rect: {
        x: anchor.relBox.x,
        y: anchor.relBox.y,
        width: anchor.relBox.w,
        height: anchor.relBox.h,
        ...(typeof anchor.relBox.offsetY === "number"
          ? { offsetY: anchor.relBox.offsetY }
          : {}),
        ...(typeof anchor.relBox.pxHeight === "number"
          ? { pxHeight: anchor.relBox.pxHeight }
          : {}),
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
