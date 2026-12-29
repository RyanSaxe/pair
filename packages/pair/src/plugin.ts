import { randomUUID } from "node:crypto";
import { PLUGIN_API_VERSION } from "@ryansaxe/pair-protocol";
import type {
  PairPlugin,
  PairPluginContext,
  PluginCollectionMutationResult,
  PluginCollectionPageInput,
  PluginCollectionPageResult,
  PluginCreateCollectionInput,
  PluginFeedbackReplyNotificationDecision,
  PluginFeedbackReplyNotificationInput,
  PluginFeedbackSubmittedInput,
  PluginSnapshotQueryInput,
  PluginUpdateCollectionInput,
  PluginUpsertCollectionPageInput,
  PluginValidateSubmissionInput,
  PluginValidateSubmissionResult,
} from "@ryansaxe/pair-protocol";
import type { SnapshotSummary } from "@ryansaxe/pair-protocol/overlay-types";
import {
  DEFAULT_OVERLAY_SCRIPT_URL,
  TsxCompiler,
  readPackageVersion,
} from "@ryansaxe/pair-server";
import type {
  ExtendedPluginContext,
  PairIndexDb,
  PairPluginFactoryContext,
  PairServerHandle,
  PairStore,
  ServerConfig,
  SseBroker,
} from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  broadcastNotificationDiff,
  closeCompletedProposalRuns,
  dispatchRoutes,
  emitMutation,
} from "./plugin-context.ts";
import type {
  PairMutationEvent,
  PairMutationKind,
  PluginState,
} from "./plugin-context.ts";
import { buildPairAfterToolGuidance } from "./plugin-guidance.ts";
import { assertAgentProposalsAllowed } from "./proposal-rules.ts";
import type { PairStateEvent } from "./round-state.ts";
import { API_ROUTES, BROWSER_ROUTES } from "./routes.ts";
import {
  PlanSnapshotError,
  assertCanAdvanceRound,
  assertPagesReadyForPlan,
  buildPlanBundle,
  countOpenDecisions,
  mergeCandidatePages,
  resolvePairSendDisabledReason,
} from "./session-rules.ts";
import { PairSessionStore } from "./session-store.ts";
import {
  PairAgreedItemSchema,
  PairAgreedTaskSchema,
  SessionPhaseSchema,
  UpsertProposalInputSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  PairProposal,
  PairSession,
  UpsertPageInput,
} from "./session-types.ts";
import { roundRoute } from "./shared/routes.ts";

export type { PairMutationEvent, PairMutationKind };

export interface CreatePairPluginOptions {
  readonly store?: PairStore;
  readonly sessions: PairSessionStore;
  readonly indexDb?: PairIndexDb;
  readonly sse?: SseBroker;
  readonly tsxCompiler?: TsxCompiler;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly overlayScriptUrl?: string;
  readonly getConfig?: () => ServerConfig;
  readonly onMutate?: (event: PairMutationEvent) => void;
}

export interface PairPluginHandle extends PairPlugin {
  readonly registerRoutes: (host: ExtendedPluginContext) => void;
  readonly attachServer: (handle: PairServerHandle) => void;
}

const AGREED_ROUTE_RE = /^\/s\/[^/]+(?:\/r\/\d+)?\/agreed\/?$/;
const WORK_ONLY_SUBMISSION_INTENTS = new Set([
  "start-proposal",
  "decline-proposal",
]);

function isExtendedPluginContext(
  ctx: PairPluginContext,
): ctx is ExtendedPluginContext {
  return "registerRoute" in ctx && typeof ctx.registerRoute === "function";
}

function buildPairAgreedSnapshots({
  route,
  collection,
}: PluginSnapshotQueryInput): SnapshotSummary[] | undefined {
  const routePath = route?.trim().split(/[?#]/, 1)[0] ?? "";
  if (!AGREED_ROUTE_RE.test(routePath)) return undefined;
  if (collection.round <= 1) return [];
  return Array.from({ length: collection.round }, (_, index) => ({
    revision: index + 1,
    format: "html",
    updatedAt: collection.updatedAt,
    createdAt: collection.updatedAt,
    title: "Agreed",
    round: index + 1,
    href: roundRoute(collection, index + 1),
  }));
}

export function createPairPlugin(
  options: CreatePairPluginOptions,
): PairPluginHandle {
  const { sessions } = options;
  const state: PluginState = {
    sessions,
    overlayScriptUrl: options.overlayScriptUrl ?? DEFAULT_OVERLAY_SCRIPT_URL,
    onMutate: options.onMutate,
    configDir: options.configDir,
    env: options.env,
    tsxCompiler:
      options.tsxCompiler ?? new TsxCompiler({ configDir: options.configDir }),
    pairStore: options.store ?? null,
    indexDb: options.indexDb ?? null,
    sse: options.sse ?? null,
    getTheme: () => options.getConfig?.().theme,
    getOverlayPrefs: () => options.getConfig?.().overlay,
  };
  sessions.attachServerStores({
    pairStore: options.store,
    indexDb: options.indexDb,
  });

  const bindServer = (
    server: Pick<
      PairServerHandle,
      "store" | "indexDb" | "sse" | "tsxCompiler" | "getConfig"
    >,
  ): void => {
    sessions.attachServerStores({
      pairStore: server.store,
      indexDb: server.indexDb,
    });
    state.pairStore = server.store;
    state.indexDb = server.indexDb;
    state.sse = server.sse;
    state.tsxCompiler = server.tsxCompiler;
    state.getTheme = () => server.getConfig().theme;
    state.getOverlayPrefs = () => server.getConfig().overlay;
  };

  const registeredHosts = new WeakSet<ExtendedPluginContext>();
  const registerRoutes = (host: ExtendedPluginContext): void => {
    if (registeredHosts.has(host)) return;
    registeredHosts.add(host);
    for (const [prefix, routes] of [
      ["/__pair/pair-shell", BROWSER_ROUTES],
      ["/s", BROWSER_ROUTES],
      ["/api/pair/sessions", API_ROUTES],
    ] as const) {
      host.registerRoute({
        prefix,
        handle: (ctx) => dispatchRoutes(routes, state, ctx),
      });
    }
  };

  return {
    id: "pair",
    kindLabel: "Pair session",
    version: readPackageVersion(import.meta.url),
    pluginApiVersion: PLUGIN_API_VERSION,
    minHubVersion: "1.0.0",
    namespace: "pair",
    register(context: PairPluginContext): void {
      context.registerNotificationProvider({
        id: "pair-notifications",
        listNotifications: () => sessions.listAllNotifications(),
        markRead: (id: string) => {
          sessions.markNotificationRead(id);
        },
      });
      context.registerSearchAdapter({
        id: "pair-search",
        listDocuments: () => sessions.buildAllSearchDocuments(),
      });
      if (!isExtendedPluginContext(context)) return;
      if (context.server) {
        bindServer(context.server);
        state.configDir ??= context.server.configDir;
        state.env ??= context.server.env;
      }
      registerRoutes(context);
    },
    onCreateCollection: (input) => handlePairCreateCollection(state, input),
    onUpdateCollection: (input) => handlePairUpdateCollection(state, input),
    onUpsertCollectionPage: (input) =>
      handlePairUpsertCollectionPage(state, input),
    getCollectionSnapshots: buildPairAgreedSnapshots,
    validateSubmission: (input) => handlePairValidateSubmission(state, input),
    onFeedbackSubmitted: (input) => handlePairFeedbackSubmitted(state, input),
    shouldNotifyFeedbackReply: resolvePairFeedbackReplyNotification,
    allowUnfinishedOnUpdatedReply: ({ batch }) =>
      Boolean(batch.intent && WORK_ONLY_SUBMISSION_INTENTS.has(batch.intent)),
    afterTool(event) {
      const session = sessions.getSession(event.targetId, {
        includeContent: false,
      });
      return buildPairAfterToolGuidance({
        event,
        configDir: state.configDir,
        env: state.env,
        phase: session?.phase,
        proposals: session?.proposals,
      });
    },
    registerRoutes,
    attachServer(handle) {
      bindServer(handle);
      registerRoutes(handle.plugins);
    },
  };
}

export function createPairAppPlugin(
  ctx: PairPluginFactoryContext,
): PairPluginHandle {
  return createPairPlugin({
    sessions: new PairSessionStore({ stateDir: ctx.stateDir }),
    configDir: ctx.configDir,
    env: ctx.env,
  });
}

export default createPairAppPlugin;

const AgreedMetadataSchema = z
  .object({
    task: PairAgreedTaskSchema.nullable().optional(),
    items: z.array(PairAgreedItemSchema).optional(),
    replace: z.boolean().optional(),
  })
  .strict();

const PairMetadataPatchSchema = z
  .object({
    phase: SessionPhaseSchema.optional(),
    agreed: AgreedMetadataSchema.optional(),
    proposals: z.array(UpsertProposalInputSchema).optional(),
    allowNewRound: z.boolean().optional(),
  })
  .passthrough();

function toUpsertPageInput(
  page: PluginCollectionPageInput,
  round?: number,
): UpsertPageInput {
  return {
    id: page.id,
    title: page.title,
    kind: page.kind,
    status: page.status,
    content: page.content,
    data: page.data,
    summary: page.summary,
    progressNote: page.progressNote || undefined,
    updated: page.updated,
    round,
  };
}

function mergeAgreedInput(
  existing: PairSession["agreed"],
  patch: z.output<typeof AgreedMetadataSchema>,
): CreateAgreedInput {
  const items = patch.items ?? existing.items;
  return {
    task: patch.task === undefined ? existing.task : (patch.task ?? undefined),
    items:
      patch.items && patch.replace === false
        ? [...existing.items, ...items]
        : items,
  };
}

function buildMutationResult(
  state: PluginState,
  session: PairSession,
  enteredPlan: boolean,
): PluginCollectionMutationResult {
  let extra: Record<string, unknown> = { phase: session.phase };
  if (enteredPlan) {
    const planUrl = `/s/${encodeURIComponent(session.id)}/plan`;
    const round = session.rounds.find((r) => r.number === session.round);
    if (round?.pages.some((p) => p.status !== "published")) {
      extra = { phase: "plan", planUrl, streaming: true };
    } else {
      const { bundle, handoffPrompt } = buildPlanBundle(session);
      extra = { phase: "plan", planBundle: bundle, handoffPrompt, planUrl };
    }
  }
  return {
    collection: state.pairStore?.getCollection(session.id) ?? undefined,
    href: `/s/${encodeURIComponent(session.id)}/agreed`,
    extra,
  };
}

function closeFinishedProposals(
  state: PluginState,
  sessionId: string,
  proposals: readonly PairProposal[],
): void {
  const completed = proposals.filter(
    (p) => p.state === "done" || p.state === "declined",
  );
  if (completed.length > 0) {
    closeCompletedProposalRuns(state, sessionId, completed);
  }
}

function handlePairCreateCollection(
  state: PluginState,
  input: PluginCreateCollectionInput,
): PluginCollectionMutationResult {
  const meta = PairMetadataPatchSchema.parse(input.metadata ?? {});
  const round = input.round ?? 1;
  const phase = meta.phase ?? "iterate";
  if (phase === "plan") {
    assertPagesReadyForPlan({
      pages: input.pages ?? [],
      round,
      currentPhase: "iterate",
    });
  }
  const { session, proposals } = state.sessions.createSessionWithProposals(
    {
      id: input.id ?? `ses-${randomUUID().slice(0, 10)}`,
      title: input.title,
      namespace: input.namespace,
      round,
      phase,
      scratch: input.scratch,
      parentTargetId: input.parentTargetId,
      lease: input.lease,
      agreed: meta.agreed && {
        task: meta.agreed.task ?? undefined,
        items: meta.agreed.items,
      },
      pages: input.pages?.map((page) => toUpsertPageInput(page)),
    },
    meta.proposals,
  );
  closeFinishedProposals(state, session.id, proposals);
  emitMutation(state, "session:created", session);
  broadcastNotificationDiff(state, null, session);
  return buildMutationResult(state, session, phase === "plan");
}

function appendPageUpdateEvents(options: {
  readonly state: PluginState;
  readonly existing: PairSession;
  readonly input: PluginUpdateCollectionInput;
  readonly timestamp: string;
  readonly events: PairStateEvent[];
}): {
  readonly kind?: PairMutationKind;
  readonly persistPages?: {
    readonly round: number;
    readonly pageIds?: ReadonlySet<string>;
  };
  readonly deletedPageIds?: readonly string[];
} {
  const { state, existing, input, timestamp, events } = options;
  const round = input.round ?? existing.round;
  if (round > existing.round) {
    events.push({
      type: "create_round",
      input: {
        number: round,
        pages: input.pages?.map((p) => toUpsertPageInput(p)),
      },
      timestamp,
      ...state.sessions.readPreviousRoundInputs(existing, round),
    });
    return { kind: "round:created", persistPages: { round } };
  }
  if (!input.pages) return {};
  if (input.replacePages) {
    const pages = input.pages.map((p) => toUpsertPageInput(p, round));
    const kept = new Set(pages.map((p) => p.id));
    const deletedPageIds =
      round === existing.round
        ? (existing.rounds.find((r) => r.number === round)?.pages ?? [])
            .map((p) => p.id)
            .filter((id) => !kept.has(id))
        : undefined;
    events.push({ type: "replace_round_pages", round, pages, timestamp });
    return { kind: "page:upserted", persistPages: { round }, deletedPageIds };
  }
  const pageIds = new Set<string>();
  for (const page of input.pages) {
    pageIds.add(page.id);
    events.push({
      type: "upsert_page",
      input: toUpsertPageInput(page, round),
      timestamp,
    });
  }
  return { kind: "page:upserted", persistPages: { round, pageIds } };
}

function appendMetadataUpdateEvents(options: {
  readonly existing: PairSession;
  readonly input: PluginUpdateCollectionInput;
  readonly meta: z.output<typeof PairMetadataPatchSchema>;
  readonly timestamp: string;
  readonly events: PairStateEvent[];
}): PairMutationKind | undefined {
  const { existing, input, meta, timestamp, events } = options;
  let kind: PairMutationKind | undefined;
  if (meta.agreed) {
    events.push({
      type: "update_agreed",
      input: mergeAgreedInput(existing.agreed, meta.agreed),
      timestamp,
    });
    kind = "agreed:updated";
  }
  for (const proposal of meta.proposals ?? []) {
    const existed = existing.proposals.some((p) => p.id === proposal.id);
    events.push({
      type: "upsert_proposal",
      input: proposal,
      idIfCreated: `prop-${randomUUID().slice(0, 10)}`,
      notificationIdIfCreated: `pnotif-${randomUUID().slice(0, 10)}`,
      timestamp,
    });
    kind ??= existed ? "proposal:updated" : "proposal:created";
  }
  if (meta.phase) {
    events.push({
      type: "update_phase",
      input: { phase: meta.phase, round: input.round },
      timestamp,
    });
    kind ??= "phase:updated";
  }
  return kind;
}

function hasMetaPatch(input: PluginUpdateCollectionInput): boolean {
  return (
    input.title !== undefined ||
    input.archived !== undefined ||
    input.scratch !== undefined ||
    input.parentTargetId !== undefined ||
    input.lease !== undefined
  );
}

function validateCollectionUpdate(
  state: PluginState,
  existing: PairSession,
  input: PluginUpdateCollectionInput,
): z.output<typeof PairMetadataPatchSchema> {
  const meta = PairMetadataPatchSchema.parse(input.metadata ?? {});
  assertCanAdvanceRound({
    pairStore: state.pairStore,
    session: existing,
    nextRound: input.round,
    allowNewRound: meta.allowNewRound,
  });
  if ((meta.phase ?? existing.phase) === "plan") {
    assertPagesReadyForPlan({
      pages: mergeCandidatePages(existing, input),
      round: input.round ?? existing.round,
      currentPhase: existing.phase,
    });
  }
  assertAgentProposalsAllowed(existing, meta.proposals);
  return meta;
}

function handlePairUpdateCollection(
  state: PluginState,
  input: PluginUpdateCollectionInput,
): PluginCollectionMutationResult {
  const col = state.pairStore?.getCollection(input.collectionId);
  const existing = state.sessions.getSession(
    input.collectionId,
    col ? { hydrateRound: col.round } : undefined,
  );
  if (!existing) throw new Error(`Session "${input.collectionId}" not found.`);
  const meta = validateCollectionUpdate(state, existing, input);
  const timestamp = new Date().toISOString();
  const events: PairStateEvent[] = [];
  if (hasMetaPatch(input)) {
    events.push({
      type: "update_meta",
      patch: {
        title: input.title,
        archived: input.archived,
        scratch: input.scratch,
        parentTargetId: input.parentTargetId,
        lease: input.lease,
      },
      timestamp,
    });
  }
  const pageBatch = appendPageUpdateEvents({
    state,
    existing,
    input,
    timestamp,
    events,
  });
  const metaKind = appendMetadataUpdateEvents({
    existing,
    input,
    meta,
    timestamp,
    events,
  });
  const { session, changed, proposals } = state.sessions.commitBatch(
    existing,
    events,
    {
      persistPages: pageBatch.persistPages,
      deletedPageIds: pageBatch.deletedPageIds,
    },
  );
  closeFinishedProposals(state, session.id, proposals);
  const mutationKind = pageBatch.kind ?? metaKind;
  if (changed && mutationKind) emitMutation(state, mutationKind, session);
  if (changed) broadcastNotificationDiff(state, existing, session);
  return buildMutationResult(state, session, meta.phase === "plan");
}

function extractAnswerLead(rawText: string | undefined): string | undefined {
  const firstLine = (rawText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return undefined;
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(firstLine)?.[1] ?? firstLine;
  const collapsed = sentence.replace(/\s+/g, " ").trim();
  return collapsed.length <= 60
    ? collapsed
    : `${collapsed.slice(0, 59).trimEnd()}…`;
}

function resolvePairFeedbackReplyNotification(
  input: PluginFeedbackReplyNotificationInput,
): PluginFeedbackReplyNotificationDecision {
  if (
    input.batch.intent &&
    WORK_ONLY_SUBMISSION_INTENTS.has(input.batch.intent)
  ) {
    return { notify: false };
  }
  if (input.outcome !== "answered") return { notify: false };
  return {
    notify: true,
    title: extractAnswerLead(input.text ?? input.summary),
    groupKey: input.batch.groupKey,
  };
}

function handlePairValidateSubmission(
  state: PluginState,
  input: PluginValidateSubmissionInput,
): PluginValidateSubmissionResult | undefined {
  if (input.intent && WORK_ONLY_SUBMISSION_INTENTS.has(input.intent)) {
    return { allowed: true };
  }
  const session = state.sessions.getSession(input.collection.id, {
    includeContent: false,
  });
  if (!session) return undefined;
  const reason = resolvePairSendDisabledReason(session);
  return reason
    ? { allowed: false, statusCode: 409, reason }
    : { allowed: true };
}

function handlePairFeedbackSubmitted(
  state: PluginState,
  { batch, collection }: PluginFeedbackSubmittedInput,
): void {
  if (batch.intent && WORK_ONLY_SUBMISSION_INTENTS.has(batch.intent)) return;
  const session = state.sessions.getSession(collection.id, {
    includeContent: false,
  });
  const round = session?.rounds.find((r) => r.number === session.round);
  if (!session || !round || round.pages.length === 0) return;
  const next = state.sessions.createRound(
    session.id,
    { number: session.round + 1 },
    { preserveContentUpdatedAt: true },
  );
  emitMutation(state, "round:created", next);
}

function assertCanPublishPage(
  state: PluginState,
  session: PairSession,
  input: PluginUpsertCollectionPageInput,
): void {
  assertCanAdvanceRound({
    pairStore: state.pairStore,
    session,
    nextRound: input.round,
  });
  const target = input.round ?? session.round;
  const round = session.rounds.find((r) => r.number === target);
  if ((round?.phase ?? session.phase) !== "plan") return;
  const openDecisionCount = countOpenDecisions(input.content, input.kind);
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Cannot publish page "${input.pageId}" into "plan" phase: ${openDecisionCount} open decision control(s) remain.`,
      openDecisionCount,
      phase: session.phase,
    });
  }
}

function handlePairUpsertCollectionPage(
  state: PluginState,
  input: PluginUpsertCollectionPageInput,
): PluginCollectionPageResult {
  const { collectionId, pageId } = input;
  const existing = state.sessions.getSession(collectionId, {
    includeContent: false,
  });
  if (existing) assertCanPublishPage(state, existing, input);
  const updated = state.sessions.upsertPage(collectionId, {
    id: pageId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    status: input.status,
    round: input.round,
    artifactId: input.artifactId,
  });
  emitMutation(state, "page:upserted", updated);
  broadcastNotificationDiff(state, existing, updated);
  const page = updated.rounds
    .find((r) => r.number === (input.round ?? updated.round))
    ?.pages.find((p) => p.id === pageId);
  return {
    href: `/s/${encodeURIComponent(collectionId)}/p/${encodeURIComponent(pageId)}`,
    round: updated.round,
    ...(page?.artifactId ? { artifactId: page.artifactId } : {}),
    ...(page?.revision === undefined ? {} : { revision: page.revision }),
  };
}
