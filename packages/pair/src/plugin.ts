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
import { assertAgentProposalsAllowed } from "./proposal-helpers.ts";
import { API_ROUTES, BROWSER_ROUTES } from "./routes.ts";
import {
  PlanSnapshotError,
  assertCanAdvanceRound,
  assertPagesReadyForPlan,
  countOpenDecisions,
  mergeCandidatePages,
  resolvePairSendDisabledReason,
} from "./session-helpers.ts";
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
  UpsertProposalInput,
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

function isExtendedPluginContext(
  ctx: PairPluginContext,
): ctx is ExtendedPluginContext {
  return "registerRoute" in ctx && typeof ctx.registerRoute === "function";
}

const AGREED_ROUTE_RE = /^\/s\/[^/]+(?:\/r\/\d+)?\/agreed\/?$/;

/** Agreed has one snapshot per round, so the overlay can compare rounds. */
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

  const collectionDeps = {
    sessions,
    getPairStore: () => state.pairStore,
    onMutate: (kind: PairMutationKind, session: PairSession) =>
      emitMutation(state, kind, session),
    syncNotifications: (
      before: PairSession | null | undefined,
      after: PairSession,
    ) => broadcastNotificationDiff(state, before, after),
    closeProposalRuns: (
      sessionId: string,
      proposals: readonly PairProposal[],
    ) => closeCompletedProposalRuns(state, sessionId, proposals),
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
        markRead: (notificationId: string) => {
          sessions.markNotificationRead(notificationId);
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
    onCreateCollection: (input) =>
      handlePairCreateCollection(collectionDeps, input),
    onUpdateCollection: (input) =>
      handlePairUpdateCollection(collectionDeps, input),
    onUpsertCollectionPage: (input) =>
      handlePairUpsertCollectionPage(collectionDeps, input),
    getCollectionSnapshots: buildPairAgreedSnapshots,
    validateSubmission: (input) =>
      handlePairValidateSubmission(collectionDeps, input),
    onFeedbackSubmitted: (input) =>
      handlePairFeedbackSubmitted(collectionDeps, input),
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

interface PairCollectionHookDeps {
  readonly sessions: PairSessionStore;
  readonly getPairStore: () => PairStore | null;
  readonly onMutate: (kind: PairMutationKind, session: PairSession) => void;
  readonly syncNotifications: (
    before: PairSession | null | undefined,
    after: PairSession,
  ) => void;
  readonly closeProposalRuns: (
    sessionId: string,
    proposals: readonly PairProposal[],
  ) => void;
}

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

function upsertProposals(
  deps: PairCollectionHookDeps,
  session: PairSession,
  proposals: readonly UpsertProposalInput[] = [],
): PairSession {
  let latest = session;
  const completed: PairProposal[] = [];
  for (const proposal of proposals) {
    const before = latest;
    const existed = before.proposals.some((p) => p.id === proposal.id);
    const result = deps.sessions.upsertProposal(session.id, proposal);
    latest = result.session;
    if (
      result.proposal.state === "done" ||
      result.proposal.state === "declined"
    ) {
      completed.push(result.proposal);
    }
    deps.onMutate(existed ? "proposal:updated" : "proposal:created", latest);
    deps.syncNotifications(before, latest);
  }
  if (completed.length > 0) deps.closeProposalRuns(session.id, completed);
  return latest;
}

function buildPlanExtras(
  deps: PairCollectionHookDeps,
  session: PairSession,
): Record<string, unknown> {
  const planUrl = `/s/${encodeURIComponent(session.id)}/plan`;
  const round = session.rounds.find((r) => r.number === session.round);
  if (round?.pages.some((p) => p.status !== "published")) {
    return { phase: "plan", planUrl, streaming: true };
  }
  const { bundle, handoffPrompt } = deps.sessions.buildPlanBundle(session.id);
  return { phase: "plan", planBundle: bundle, handoffPrompt, planUrl };
}

function buildMutationResult(
  deps: PairCollectionHookDeps,
  session: PairSession,
  enteredPlan: boolean,
): PluginCollectionMutationResult {
  const collection = deps.getPairStore()?.getCollection(session.id);
  return {
    collection: collection ?? undefined,
    href: `/s/${encodeURIComponent(session.id)}/agreed`,
    extra: enteredPlan
      ? buildPlanExtras(deps, session)
      : { phase: session.phase },
  };
}

function handlePairCreateCollection(
  deps: PairCollectionHookDeps,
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
  const created = deps.sessions.createSession({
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
  });
  deps.onMutate("session:created", created);
  const session = upsertProposals(deps, created, meta.proposals);
  return buildMutationResult(deps, session, phase === "plan");
}

function applyMeta(
  deps: PairCollectionHookDeps,
  session: PairSession,
  {
    title,
    archived,
    scratch,
    parentTargetId,
    lease,
  }: PluginUpdateCollectionInput,
): PairSession {
  const unchanged =
    title === undefined &&
    archived === undefined &&
    scratch === undefined &&
    parentTargetId === undefined &&
    lease === undefined;
  return unchanged
    ? session
    : deps.sessions.updateSessionMeta(session.id, {
        title,
        archived,
        scratch,
        parentTargetId,
        lease,
      });
}

function applyPages(
  deps: PairCollectionHookDeps,
  session: PairSession,
  { round = session.round, pages, replacePages }: PluginUpdateCollectionInput,
): PairSession {
  if (round > session.round) {
    const next = deps.sessions.createRound(session.id, {
      number: round,
      pages: pages?.map((page) => toUpsertPageInput(page)),
    });
    deps.onMutate("round:created", next);
    deps.syncNotifications(session, next);
    return next;
  }
  if (!pages) return session;
  if (replacePages) {
    const latest = deps.sessions.replaceRoundPages(session.id, {
      round,
      pages: pages.map((page) => toUpsertPageInput(page, round)),
    });
    deps.onMutate("page:upserted", latest);
    deps.syncNotifications(session, latest);
    return latest;
  }
  let latest = session;
  for (const page of pages) {
    latest = deps.sessions.upsertPage(
      session.id,
      toUpsertPageInput(page, round),
    );
  }
  deps.onMutate("page:upserted", latest);
  deps.syncNotifications(session, latest);
  return latest;
}

function handlePairUpdateCollection(
  deps: PairCollectionHookDeps,
  input: PluginUpdateCollectionInput,
): PluginCollectionMutationResult {
  const existing = deps.sessions.getSession(input.collectionId);
  if (!existing) throw new Error(`Session "${input.collectionId}" not found.`);
  const meta = PairMetadataPatchSchema.parse(input.metadata ?? {});
  assertCanAdvanceRound({
    pairStore: deps.getPairStore(),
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

  let session = applyPages(deps, applyMeta(deps, existing, input), input);
  if (meta.agreed) {
    session = deps.sessions.updateAgreed(
      session.id,
      mergeAgreedInput(session.agreed, meta.agreed),
    );
    deps.onMutate("agreed:updated", session);
  }
  session = upsertProposals(deps, session, meta.proposals);
  if (meta.phase) {
    session = deps.sessions.updatePhase(session.id, {
      phase: meta.phase,
      round: input.round,
    });
    deps.onMutate("phase:updated", session);
  }
  return buildMutationResult(deps, session, meta.phase === "plan");
}

const WORK_ONLY_SUBMISSION_INTENTS = new Set([
  "start-proposal",
  "decline-proposal",
]);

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

/**
 * Silences plumbing reply notifications for work decisions, acknowledgements,
 * and round updates (which "Round N is ready" already announces).
 */
function resolvePairFeedbackReplyNotification(
  input: PluginFeedbackReplyNotificationInput,
): PluginFeedbackReplyNotificationDecision {
  const intent = input.batch.intent;
  if (intent && WORK_ONLY_SUBMISSION_INTENTS.has(intent)) {
    return { notify: false };
  }
  if (input.outcome !== "answered") {
    return { notify: false };
  }
  return {
    notify: true,
    title: extractAnswerLead(input.text ?? input.summary),
    groupKey: input.batch.groupKey,
  };
}

function handlePairValidateSubmission(
  deps: PairCollectionHookDeps,
  input: PluginValidateSubmissionInput,
): PluginValidateSubmissionResult | undefined {
  if (input.intent && WORK_ONLY_SUBMISSION_INTENTS.has(input.intent)) {
    return { allowed: true };
  }
  const session = deps.sessions.getSession(input.collection.id, {
    includeContent: false,
  });
  if (!session) return undefined;
  const reason = resolvePairSendDisabledReason(session);
  return reason
    ? { allowed: false, statusCode: 409, reason }
    : { allowed: true };
}

/** Send opens the next round, unless the current one is still empty. */
function handlePairFeedbackSubmitted(
  deps: PairCollectionHookDeps,
  { batch, collection }: PluginFeedbackSubmittedInput,
): void {
  if (batch.intent && WORK_ONLY_SUBMISSION_INTENTS.has(batch.intent)) return;
  const session = deps.sessions.getSession(collection.id, {
    includeContent: false,
  });
  const round = session?.rounds.find((r) => r.number === session.round);
  if (!session || !round || round.pages.length === 0) return;
  const next = deps.sessions.createRound(
    session.id,
    { number: session.round + 1 },
    { preserveContentUpdatedAt: true },
  );
  deps.onMutate("round:created", next);
}

function assertCanPublishPage(
  deps: PairCollectionHookDeps,
  session: PairSession,
  input: PluginUpsertCollectionPageInput,
): void {
  assertCanAdvanceRound({
    pairStore: deps.getPairStore(),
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
  deps: PairCollectionHookDeps,
  input: PluginUpsertCollectionPageInput,
): PluginCollectionPageResult {
  const { collectionId, pageId } = input;
  const existing = deps.sessions.getSession(collectionId);
  if (existing) assertCanPublishPage(deps, existing, input);
  const updated = deps.sessions.upsertPage(collectionId, {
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
  deps.onMutate("page:upserted", updated);
  deps.syncNotifications(existing, updated);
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
