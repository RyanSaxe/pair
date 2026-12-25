/**
 * Long-lived overlay stores and the per-render model built from them: server,
 * route, and dock data plus the actions every surface shares.
 */
import { useMemo, useRef, useSyncExternalStore } from "react";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { createConsoleStore } from "./console/consoleMachine.ts";
import {
  createDockStore,
  useActiveDockSlot,
  useDockStore,
} from "./dock/dockMachine.ts";
import { useSafeRect } from "./dock/safeRect.ts";
import { scrollAndPulseFindQuery } from "./findPulse.ts";
import {
  useHashTarget,
  useHostModalCommands,
  usePendingOpen,
  useSendFileUploads,
} from "./hooks/useOverlayEffects.ts";
import { useOverlayRouteConfig } from "./hooks/useRouteConfig.ts";
import {
  useHubUnseenSummary,
  useInboxDataSync,
} from "./hooks/useWorkbenchLifecycle.ts";
import { useDockActionsState, type DockActionRegistry } from "./hostBridge.ts";
import { useRoutePath } from "./lib/navigation.ts";
import { createOverlayActions } from "./overlayActions.ts";
import type { OverlayContextValue } from "./OverlayContext.tsx";
import { createPinEngine } from "./pins/pinEngine.ts";
import { filterItemsByRevision } from "./route.ts";
import { resolveHubBase } from "./state/notifications.ts";
import {
  createOverlayCommands,
  scrollAnchorIfOffscreen,
} from "./store/commands.ts";
import { shouldShowOutlineTrigger } from "./store/outline.ts";
import { createOverlayStore, IDLE_SURFACE } from "./store/overlayStore.ts";
import { selectDerivedStatus } from "./store/presentation.ts";
import { createOverlaySyncRuntime } from "./store/syncEffects.ts";
import { createPointerStore } from "./targeting/pointerMachine.ts";
import type { OverlayTransport } from "./transport.ts";
import { createFileUploader } from "./uploads.ts";
import { createWorkbenchStore } from "./workbench/workbenchStore.ts";

export interface OverlayAppProps {
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly hostElement: HTMLElement;
  readonly dockActionRegistry: DockActionRegistry;
}

type OverlayKernel = ReturnType<typeof createOverlayKernel>;

export function createOverlayKernel({ config, transport }: OverlayAppProps) {
  const store = createOverlayStore(config);
  const runtime = createOverlaySyncRuntime({ store, config, transport });
  return {
    store,
    runtime,
    commands: createOverlayCommands({ store, runtime, config, transport }),
    dockStore: createDockStore(config.artifactId),
    consoleStore: createConsoleStore(),
    workbenchStore: createWorkbenchStore(),
    pointerStore: createPointerStore(),
    pinEngine: createPinEngine(),
  };
}

/** Server, route, and dock data behind every surface, plus their actions. */
export function useOverlayModel(props: OverlayAppProps, kernel: OverlayKernel) {
  const { config, transport, hostElement } = props;
  const { store, runtime, commands, workbenchStore } = kernel;
  const { artifactId } = config;
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getState,
  );
  const currentRoute = useRoutePath(artifactId);
  const hubBase = resolveHubBase(config);
  const dockActions = useDockActionsState(props.dockActionRegistry);
  useHostModalCommands(props.dockActionRegistry, store);
  const route = useOverlayRouteConfig(config, () =>
    store.dispatch({ type: "set_surface", next: IDLE_SURFACE, force: true }),
  );
  const { readOnlyNotes, loadedRevision } = route;
  const derived = selectDerivedStatus({
    state,
    config,
    loadedRevision,
    readOnlyNotes,
    hostStatus: dockActions.hostStatus,
  });
  const notifications = useInboxDataSync({
    hubBase,
    artifactId,
    refreshSignal: derived.inboxSignal,
  });
  const hubsSummary = useHubUnseenSummary({
    hubBase,
    currentArtifactId: artifactId,
    refreshSignal: derived.hubsSignal,
  });
  const uploadFile = useMemo(
    () => createFileUploader({ hubBase, artifactId, transport }),
    [hubBase, artifactId, transport],
  );
  const sendUploads = useSendFileUploads(uploadFile);
  const showOutlineTrigger = shouldShowOutlineTrigger(config, route.outline);
  const actions = createOverlayActions({
    config,
    transport,
    hostElement,
    store,
    runtime,
    commands,
    workbenchStore,
    readOnlyNotes,
    showOutlineTrigger,
    notifications,
    hubsSummary,
    dockActions,
    sendUploads,
    uploadFile,
  });
  const context: OverlayContextValue = {
    config,
    hubBase,
    hostElement,
    transport,
    store,
    state,
    runtime,
    commands,
    actions,
    workbenchStore,
    route,
    currentRoute,
    routeComments: filterItemsByRevision({
      notes: state.feedback.notes,
      threads: state.feedback.threads,
      revision: loadedRevision,
      scopeByRevision: route.scopeCommentsByRevision,
      readOnlyNotes,
    }),
    notifications,
    sendUploads,
    dockActions,
    dockSlot: useActiveDockSlot(),
    dockFolded: useDockStore(kernel.dockStore).folded,
    dockSafe: useSafeRect(),
    handoffText: derived.handoffText,
    sendSubmitRef: useRef<(() => void) | null>(null),
    sheetEscapeRef: useRef<(() => boolean) | null>(null),
  };
  return { context, derived, hubsSummary, showOutlineTrigger };
}

/** Restores work after a navigation: pending opens, drafts, and hash links. */
export function useDeepLinks(ctx: OverlayContextValue): void {
  const { config, state, store, commands, actions, currentRoute } = ctx;
  const { artifactId } = config;
  const openItem = (kind: "note" | "thread", id: string): void => {
    actions.resetModes();
    commands.openFeedbackItem(kind, id);
  };
  usePendingOpen({
    artifactId,
    feedback: state.feedback,
    onOpen: openItem,
    onRestoreDraft: ({ mode, anchor, rect, draft }) => {
      actions.resetModes();
      scrollAnchorIfOffscreen(anchor);
      store.setSurface({
        kind: "popover",
        selection: { kind: "new", mode, anchor, rect },
        draft,
      });
    },
  });
  useHashTarget({
    artifactId,
    currentRoute,
    feedback: state.feedback,
    hydrated: state.hydrated,
    onOpenItem: openItem,
    onOpenWorkbenchThread: (initialThreadId) => {
      actions.resetModes();
      actions.openUpdatesSheet({ initialThreadId });
    },
    onFindText: (query) => {
      store.dispatch({
        type: "set_surface",
        next: IDLE_SURFACE,
        onlyIfKind: "sheet",
      });
      scrollAndPulseFindQuery(query, ctx.hostElement);
    },
  });
}
