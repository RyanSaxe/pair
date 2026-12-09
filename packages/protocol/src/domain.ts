import { z } from "zod";
import { NamespaceSchema, OriginRelativeHrefSchema } from "./urls.ts";

export const ArtifactKindSchema = z.enum(["html", "tsx", "url"]);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

export const LivenessStateSchema = z.enum(["live", "offline", "archived"]);
export type LivenessState = z.infer<typeof LivenessStateSchema>;

export const AgentLeaseSchema = z.object({
  holderId: z.string().min(1),
  cli: z.string().min(1),
  pid: z.number().int().positive().optional(),
  host: z.string().min(1).optional(),
  startedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type AgentLease = z.infer<typeof AgentLeaseSchema>;

export interface DeriveLivenessInput {
  readonly archived?: boolean;
  readonly lease?: AgentLease | null;
  readonly upstreamReachable?: boolean;
  readonly nowMs?: number;
}

export function deriveLiveness(input: DeriveLivenessInput): LivenessState {
  if (input.archived) return "archived";
  if (input.upstreamReachable === false) return "offline";
  const lease = input.lease;
  if (!lease) return "offline";
  const now = input.nowMs ?? Date.now();
  const expiresMs = Date.parse(lease.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= now) return "offline";
  return "live";
}

export const AnchorRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});

export const AnchorSchema = z.object({
  type: z.enum(["text", "element", "region", "page"]),
  quote: z.string().optional(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
  selector: z.string().optional(),
  rect: AnchorRectSchema.optional(),
  route: z.string().optional(),
  pageId: z.string().optional(),
});
export type Anchor = z.infer<typeof AnchorSchema>;

export const AttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  path: z.string().min(1),
  kind: z.enum(["image", "file"]),
  createdAt: z.string().datetime(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const ThreadStateSchema = z.enum([
  "unread",
  "replying",
  "waiting",
  "resolved",
]);
export type ThreadState = z.infer<typeof ThreadStateSchema>;

export const ThreadMessageSchema = z.object({
  id: z.string().min(1),
  author: z.enum(["reviewer", "agent"]),
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  ack: z.boolean().optional(),
  agreed: z.boolean().optional(),
  attachments: z.array(AttachmentSchema).optional(),
  createdAt: z.string().datetime(),
});
export type ThreadMessage = z.infer<typeof ThreadMessageSchema>;

export const ThreadSchema = z.object({
  id: z.string().min(1),
  targetId: z.string().min(1),
  pageId: z.string().optional(),
  revision: z.number().int().positive(),
  anchor: AnchorSchema,
  state: ThreadStateSchema,
  messages: z.array(ThreadMessageSchema).min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Thread = z.infer<typeof ThreadSchema>;

export const SessionPhaseSchema = z.enum(["iterate", "plan", "build"]);
export type SessionPhase = z.infer<typeof SessionPhaseSchema>;

export const SendIntentSchema = z.enum([
  "keep-iterating",
  "write-plan",
  "build",
  "update-plan",
  "back-to-iterating",
  "build-from-plan",
  "keep-building",
]);
export type SendIntent = z.infer<typeof SendIntentSchema>;

export interface PhaseSendIntentOption {
  readonly id: SendIntent;
  readonly label: string;
  readonly description: string;
  readonly isDefault: boolean;
}

const PHASE_INTENTS: Readonly<
  Record<SessionPhase, readonly PhaseSendIntentOption[]>
> = {
  iterate: [
    {
      id: "keep-iterating",
      label: "Keep iterating",
      description: "Continue exploring options in the next round.",
      isDefault: true,
    },
    {
      id: "write-plan",
      label: "Write a plan",
      description:
        "Distill a self-contained Plan snapshot with no open choices.",
      isDefault: false,
    },
    {
      id: "build",
      label: "Build",
      description: "Start building what Agreed describes now.",
      isDefault: false,
    },
  ],
  plan: [
    {
      id: "update-plan",
      label: "Update plan",
      description:
        "Publish a complete revised Plan snapshot with your changes.",
      isDefault: true,
    },
    {
      id: "back-to-iterating",
      label: "Back to iterating",
      description: "Return to discovery rounds to explore open questions.",
      isDefault: false,
    },
    {
      id: "build-from-plan",
      label: "Build from plan",
      description: "Approve this Plan snapshot and start building.",
      isDefault: false,
    },
  ],
  build: [
    {
      id: "keep-building",
      label: "Keep building",
      description: "Apply your feedback and continue building.",
      isDefault: true,
    },
    {
      id: "back-to-iterating",
      label: "Back to iterating",
      description: "Pause building to rethink design or scope.",
      isDefault: false,
    },
    {
      id: "write-plan",
      label: "Write a plan",
      description: "Distill an updated Plan snapshot before further edits.",
      isDefault: false,
    },
  ],
};

export function getPhaseSendIntents(
  phase: SessionPhase,
): readonly PhaseSendIntentOption[] {
  return PHASE_INTENTS[phase];
}

export const FeedbackItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["note", "decision", "checklist", "question", "drawing"]),
  pageId: z.string().optional(),
  label: z.string().optional(),
  text: z.string().optional(),
  value: z.union([z.string(), z.array(z.string())]).optional(),
  anchor: AnchorSchema.optional(),
  attachments: z.array(AttachmentSchema).optional(),
});
export type FeedbackItem = z.infer<typeof FeedbackItemSchema>;

export const FeedbackBatchSchema = z.object({
  id: z.string().min(1),
  targetId: z.string().min(1),
  revision: z.number().int().positive(),
  phase: SessionPhaseSchema.default("iterate"),
  intent: SendIntentSchema.default("keep-iterating"),
  summary: z.string().optional(),
  everythingElseLooksGood: z.boolean().default(false),
  items: z.array(FeedbackItemSchema),
  attachments: z.array(AttachmentSchema).default([]),
  createdAt: z.string().datetime(),
  repliedAt: z.string().datetime().optional(),
  outcome: z.enum(["updated", "answered", "acknowledged"]).optional(),
});
export type FeedbackBatch = z.infer<typeof FeedbackBatchSchema>;

export const RevisionSchema = z.object({
  number: z.number().int().positive(),
  kind: ArtifactKindSchema,
  summary: z.string().optional(),
  contentPath: z.string().min(1),
  dataPath: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
});
export type Revision = z.infer<typeof RevisionSchema>;

export const ArtifactSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: ArtifactKindSchema,
  providerId: z.string().min(1).default("artifact"),
  namespace: NamespaceSchema.optional(),
  upstreamUrl: z.string().url().optional(),
  archived: z.boolean().default(false),
  lease: AgentLeaseSchema.nullable().default(null),
  currentRevision: z.number().int().positive(),
  revisions: z.array(RevisionSchema).min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const CollectionPageSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  artifactId: z.string().min(1),
  href: OriginRelativeHrefSchema,
  status: z.enum(["pending", "started", "published"]).default("published"),
  progressNote: z.string().optional(),
});
export type CollectionPage = z.infer<typeof CollectionPageSchema>;

export const CollectionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  providerId: z.string().min(1).default("pair"),
  namespace: NamespaceSchema.optional(),
  round: z.number().int().positive(),
  phase: SessionPhaseSchema.default("iterate"),
  archived: z.boolean().default(false),
  lease: AgentLeaseSchema.nullable().default(null),
  pages: z.array(CollectionPageSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Collection = z.infer<typeof CollectionSchema>;

export const PlanPageSnapshotSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: ArtifactKindSchema,
  content: z.string().min(1),
});

export const PlanBundleSchema = z.object({
  collectionId: z.string().min(1),
  title: z.string().min(1),
  round: z.number().int().positive(),
  agreedHtml: z.string().min(1),
  pages: z.array(PlanPageSnapshotSchema).min(1),
  openDecisionCount: z.literal(0),
  generatedAt: z.string().datetime(),
});
export type PlanBundle = z.infer<typeof PlanBundleSchema>;
