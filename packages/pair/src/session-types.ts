import {
  AgentLeaseSchema,
  ArtifactKindSchema,
  NamespaceSchema,
  NotificationCategorySchema,
  NotificationMetaShape,
  OriginRelativeHrefSchema,
} from "@ryansaxe/pair-protocol";
import type { AgentLease, Collection } from "@ryansaxe/pair-protocol";
import { z } from "zod";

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
      description: "Write a final plan once all choices are settled.",
      isDefault: false,
    },
    {
      id: "build",
      label: "Build",
      description: "Build the current agreed scope and apply your notes.",
      isDefault: false,
    },
  ],
  plan: [
    {
      id: "update-plan",
      label: "Update plan",
      description: "Revise the plan with your changes.",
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
      description: "Approve this plan and start building.",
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
      description: "Write an updated plan before making more edits.",
      isDefault: false,
    },
  ],
};

export function getPhaseSendIntents(
  phase: SessionPhase,
): readonly PhaseSendIntentOption[] {
  return PHASE_INTENTS[phase];
}

export const PlanPageSnapshotSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: ArtifactKindSchema,
  content: z.string().min(1),
});
export type PlanPageSnapshot = z.infer<typeof PlanPageSnapshotSchema>;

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

export const PairPageStatusSchema = z.enum(["pending", "started", "published"]);
export type PairPageStatus = z.infer<typeof PairPageStatusSchema>;

export const PairWorkStepStatusSchema = z.enum(["done", "running", "queued"]);
export type PairWorkStepStatus = z.infer<typeof PairWorkStepStatusSchema>;

export const PairProposalRecommendSchema = z.enum([
  "here",
  "sub-session",
  "new-agent",
]);
export type PairProposalRecommend = z.infer<typeof PairProposalRecommendSchema>;

export const PairProposalStateSchema = z.enum([
  "open",
  "here",
  "sub",
  "agent",
  "done",
  "declined",
]);
export type PairProposalState = z.infer<typeof PairProposalStateSchema>;

export const PairProposalOriginSchema = z.enum(["agent", "reviewer"]);
export type PairProposalOrigin = z.infer<typeof PairProposalOriginSchema>;

export const PairProposalImageSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  url: OriginRelativeHrefSchema,
});
export type PairProposalImage = z.infer<typeof PairProposalImageSchema>;

export const WorkItemPlaceSchema = z.enum(["here", "sub", "agent"]);
export type WorkItemPlace = z.infer<typeof WorkItemPlaceSchema>;

export const PairProposalActionSchema = z.enum([
  "here",
  "sub",
  "agent",
  "decline",
  "undo",
  "toggle-plan",
]);
export type PairProposalAction = z.infer<typeof PairProposalActionSchema>;

export const PairAgreedTaskSchema = z.object({
  eyebrow: z.string().min(1).optional(),
  title: z.string().min(1),
  summary: z.string().min(1).optional(),
});
export type PairAgreedTask = z.infer<typeof PairAgreedTaskSchema>;

export const PairAgreedItemSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  detail: z.string().optional(),
  badge: z.enum(["New", "Updated"]).optional(),
  sourceLabel: z.string().optional(),
  sourceQuote: z.string().optional(),
});
export type PairAgreedItem = z.infer<typeof PairAgreedItemSchema>;

export const PairAgreedSchema = z.object({
  task: PairAgreedTaskSchema.optional(),
  items: z.array(PairAgreedItemSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type PairAgreed = z.infer<typeof PairAgreedSchema>;

export const PairPageProgressLogEntrySchema = z.object({
  at: z.string().datetime(),
  note: z.string().min(1),
});
export type PairPageProgressLogEntry = z.infer<
  typeof PairPageProgressLogEntrySchema
>;

export const PairPageSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: ArtifactKindSchema.default("html"),
  status: PairPageStatusSchema.default("published"),
  content: z.string().default(""),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  artifactId: z.string().min(1).optional(),
  revision: z.number().int().positive().optional(),
  progressNote: z.string().optional(),
  startedAt: z.string().datetime().optional(),
  publishedAt: z.string().datetime().optional(),
  progressLog: z.array(PairPageProgressLogEntrySchema).optional(),
  updated: z.boolean().default(false),
  updatedAt: z.string().datetime(),
});
export type PairPage = z.infer<typeof PairPageSchema>;

export const PairRoundSchema = z.object({
  number: z.number().int().positive(),
  phase: SessionPhaseSchema.default("iterate"),
  label: z.string().optional(),
  pages: z.array(PairPageSchema).default([]),
  agreed: PairAgreedSchema.optional(),
  snapshotInputs: z.record(z.unknown()).optional(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PairRound = z.infer<typeof PairRoundSchema>;

export const PairWorkStepSchema = z.object({
  id: z.string().min(1).optional(),
  label: z.string().min(1),
  status: PairWorkStepStatusSchema.default("queued"),
});
export type PairWorkStep = z.infer<typeof PairWorkStepSchema>;

export const PairProposalSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  delivers: z.string().default(""),
  steps: z.array(PairWorkStepSchema).default([]),
  recommend: PairProposalRecommendSchema.default("here"),
  planItFirst: z.boolean().default(false),
  state: PairProposalStateSchema.default("open"),
  origin: PairProposalOriginSchema.default("agent"),
  savedDraft: z.boolean().default(false),
  images: z.array(PairProposalImageSchema).default([]),
  startedWords: z.string().optional(),
  result: z.string().optional(),
  threadId: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PairProposal = z.infer<typeof PairProposalSchema>;

export const PairProgressEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  detail: z.string().min(1),
  status: PairWorkStepStatusSchema.default("running"),
  elapsedSeconds: z.number().nonnegative().optional(),
  updatedAt: z.string().datetime(),
});
export type PairProgressEntry = z.infer<typeof PairProgressEntrySchema>;

export const PairSessionNotificationSchema = z.object({
  ...NotificationMetaShape,
  id: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  category: NotificationCategorySchema,
  href: OriginRelativeHrefSchema,
  fallbackHref: OriginRelativeHrefSchema,
  unread: z.boolean().default(true),
  createdAt: z.string().datetime(),
});
export type PairSessionNotification = z.infer<
  typeof PairSessionNotificationSchema
>;

export const RoundSeenPagesSchema = z.preprocess(
  (raw) => {
    if (Array.isArray(raw)) {
      const migrated: Record<string, number> = {};
      for (const item of raw) {
        if (typeof item === "string" && item.trim().length > 0) {
          migrated[item.trim()] = 1;
        }
      }
      return migrated;
    }
    return raw;
  },
  z.record(z.string(), z.number().int().positive()),
);
export type RoundSeenPages = z.infer<typeof RoundSeenPagesSchema>;

/** Highest page revision the reviewer has seen, by page ID, for each round. */
export const SeenPagesMapSchema = z
  .record(z.string(), RoundSeenPagesSchema)
  .default({});

export const PairSessionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  namespace: NamespaceSchema.default("pair"),
  round: z.number().int().positive(),
  phase: SessionPhaseSchema.default("iterate"),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().default(null),
  agreed: PairAgreedSchema,
  rounds: z.array(PairRoundSchema).min(1),
  proposals: z.array(PairProposalSchema).default([]),
  notifications: z.array(PairSessionNotificationSchema).default([]),
  seenPages: SeenPagesMapSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PairSession = z.infer<typeof PairSessionSchema>;

export const CreateAgreedInputSchema = z.object({
  task: PairAgreedTaskSchema.optional(),
  items: z.array(PairAgreedItemSchema).default([]),
});
export type CreateAgreedInput = z.input<typeof CreateAgreedInputSchema>;

export const UpsertPageInputSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: ArtifactKindSchema.default("html"),
  status: PairPageStatusSchema.default("published"),
  content: z.string().default(""),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  artifactId: z.string().min(1).optional(),
  revision: z.number().int().positive().optional(),
  progressNote: z.string().optional(),
  updated: z.boolean().optional(),
  round: z.number().int().positive().optional(),
  phase: SessionPhaseSchema.optional(),
});
export type UpsertPageInput = z.input<typeof UpsertPageInputSchema>;

export const UpdatePhaseInputSchema = z.object({
  phase: SessionPhaseSchema,
  round: z.number().int().positive().optional(),
});

export const MarkSeenPagesInputSchema = z.object({
  round: z.number().int().positive(),
  pages: z
    .record(z.string().min(1), z.number().int().positive())
    .refine((rec) => Object.keys(rec).length > 0, {
      message: "Expected non-empty pages.",
    })
    .refine((rec) => Object.keys(rec).length <= 200, {
      message: "At most 200 pages may be marked seen per request.",
    }),
});

export type UpdatePhaseInput = z.input<typeof UpdatePhaseInputSchema>;

export const CreateSessionInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  namespace: NamespaceSchema.default("pair"),
  round: z.number().int().positive().default(1),
  phase: SessionPhaseSchema.default("iterate"),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().default(null),
  agreed: CreateAgreedInputSchema.optional(),
  pages: z.array(UpsertPageInputSchema).default([]),
});
export type CreateSessionInput = z.input<typeof CreateSessionInputSchema>;

export const CreateRoundInputSchema = z.object({
  number: z.number().int().positive().optional(),
  phase: SessionPhaseSchema.optional(),
  label: z.string().optional(),
  agreed: CreateAgreedInputSchema.optional(),
  pages: z.array(UpsertPageInputSchema).default([]),
});
export type CreateRoundInput = z.input<typeof CreateRoundInputSchema>;

const StepInputSchema = z.union([z.string().min(1), PairWorkStepSchema]);

export const CreateProposalInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  delivers: z.string().min(1),
  steps: z.array(StepInputSchema).default([]),
  recommend: PairProposalRecommendSchema.default("here"),
  planItFirst: z.boolean().default(false),
  state: PairProposalStateSchema.default("open"),
  result: z.string().optional(),
  threadId: z.string().min(1).optional(),
});
export type CreateProposalInput = z.input<typeof CreateProposalInputSchema>;

export const UpsertProposalInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  delivers: z.string().min(1).optional(),
  steps: z.array(StepInputSchema).optional(),
  recommend: PairProposalRecommendSchema.optional(),
  planItFirst: z.boolean().optional(),
  state: PairProposalStateSchema.optional(),
  result: z.string().optional(),
  threadId: z.string().min(1).optional(),
});
export type UpsertProposalInput = z.input<typeof UpsertProposalInputSchema>;

export const ProposalActionInputSchema = z.object({
  action: PairProposalActionSchema.optional(),
  planItFirst: z.boolean().optional(),
});
export type ProposalActionInput = z.input<typeof ProposalActionInputSchema>;

export const CreateWorkItemInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().trim().min(1, "Title is required.").max(240),
  delivers: z.string().trim().max(4000).default(""),
  place: WorkItemPlaceSchema.default("here"),
  planItFirst: z.boolean().default(false),
  mode: z.enum(["start", "save"]).default("save"),
  images: z.array(PairProposalImageSchema).max(12).default([]),
});
export type CreateWorkItemInput = z.input<typeof CreateWorkItemInputSchema>;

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
    scratch: collection.scratch,
    parentTargetId: collection.parentTargetId,
    lease: collection.lease,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  });
}

export interface PairSessionSummary {
  readonly id: string;
  readonly title: string;
  readonly namespace: string;
  readonly round: number;
  readonly phase: SessionPhase;
  readonly archived: boolean;
  readonly scratch?: boolean;
  readonly parentTargetId?: string;
  readonly lease: AgentLease | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

function parsePhaseFromMetadata(metadata: unknown): SessionPhase {
  if (typeof metadata !== "object" || metadata === null) return "iterate";
  const parsed = SessionPhaseSchema.safeParse(Reflect.get(metadata, "phase"));
  return parsed.success ? parsed.data : "iterate";
}

export function toSessionSummary(collection: Collection): PairSessionSummary {
  return {
    id: collection.id,
    title: collection.title,
    namespace: collection.namespace ?? "pair",
    round: collection.round,
    phase: parsePhaseFromMetadata(collection.metadata),
    archived: collection.archived,
    ...(collection.scratch ? { scratch: true } : {}),
    ...(collection.parentTargetId
      ? { parentTargetId: collection.parentTargetId }
      : {}),
    lease: collection.lease,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  };
}
