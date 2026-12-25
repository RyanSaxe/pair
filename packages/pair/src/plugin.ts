import type {
  PairPlugin,
  PairPluginContext,
  PluginSnapshotQueryInput,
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
import { API_ROUTES } from "./api-routes.ts";
import { BROWSER_ROUTES } from "./browser-routes.ts";
import {
  handlePairCreateCollection,
  handlePairFeedbackSubmitted,
  handlePairUpdateCollection,
  handlePairUpsertCollectionPage,
  handlePairValidateSubmission,
} from "./plugin-collection.ts";
import {
  announceLatestProposal,
  dispatchRoutes,
  emitMutation,
} from "./plugin-context.ts";
import type {
  PairMutationEvent,
  PairMutationKind,
  PluginState,
} from "./plugin-context.ts";
import { buildPairAfterToolGuidance } from "./plugin-guidance.ts";
import { PairSessionStore } from "./session-store.ts";
import type { PairSession } from "./session-types.ts";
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
    onMutate: (kind: PairMutationKind, session: PairSession) => {
      emitMutation(state, kind, session);
      if (kind === "proposal:created") announceLatestProposal(state, session);
    },
  };

  return {
    id: "pair",
    kindLabel: "Pair session",
    version: readPackageVersion(import.meta.url),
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
    afterTool(event) {
      const session = sessions.getSession(event.targetId);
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
