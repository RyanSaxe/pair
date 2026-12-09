import { ThemeConfigSchema, isOriginRelativeHref } from "@pair/protocol";
import type { LivenessState, SessionPhase, ThemeConfig } from "@pair/protocol";
import { createOverlayController } from "./controller.ts";
import type { OverlayController } from "./controller.ts";
import { clearChildren, createEl } from "./dom-utils.ts";
import {
  attachHostInteractions,
  handleOverlayKeydown,
} from "./interactions.ts";
import { renderBellModal } from "./render-bell.ts";
import { renderComposerModal, renderHandoffModal } from "./render-composer.ts";
import { renderDockElements } from "./render-dock.ts";
import { renderSearchModal } from "./render-search.ts";
import { renderSendModal } from "./render-send.ts";
import { renderStageModal, startRegionCapture } from "./stage.ts";
import type { CaptureRect, RegionCaptureHandle } from "./stage.ts";
import {
  createInitialState,
  readCommentOnStorage,
  reduceOverlayState,
  writeCommentOnStorage,
} from "./state.ts";
import type { OverlayAction, OverlayState } from "./state.ts";
import { buildOverlayCss } from "./styles.ts";
import { attachOverlayHost } from "./top-layer.ts";
import { createOverlayTransport } from "./transport.ts";
import type { OverlayTransport } from "./transport.ts";

export interface MountOverlayOptions {
  readonly doc?: Document;
  readonly targetId?: string;
  readonly title?: string;
  readonly revision?: number;
  readonly namespace?: string;
  readonly agentName?: string;
  readonly phase?: SessionPhase;
  readonly liveness?: LivenessState;
  readonly theme?: Partial<ThemeConfig>;
  readonly apiBase?: string;
  readonly transport?: OverlayTransport;
}

export interface MountedOverlay {
  readonly host: HTMLElement;
  readonly shadowRoot: ShadowRoot;
  getState(): OverlayState;
  dispatch(action: OverlayAction): void;
  applyTheme(theme: Partial<ThemeConfig>): void;
  destroy(): void;
}

function resolveColorMode(mode: ThemeConfig["mode"] | undefined): string {
  if (mode === "dark" || mode === "light") return mode;
  if (typeof globalThis.matchMedia === "function") {
    return globalThis.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "light";
}

function getSafeSessionStorage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function parseThemeEventDetail(evt: Event): Partial<ThemeConfig> | null {
  if (!(evt instanceof CustomEvent)) return null;
  const parsed = ThemeConfigSchema.partial().safeParse(evt.detail);
  return parsed.success ? parsed.data : null;
}

function navigateIfSafe(href: string): void {
  if (!isOriginRelativeHref(href)) return;
  if (typeof globalThis.location !== "undefined") {
    globalThis.location.assign(href);
  }
}

function renderActiveModalElement(options: {
  doc: Document;
  state: OverlayState;
  transport: OverlayTransport;
  controller: OverlayController;
  dispatch: (action: OverlayAction) => void;
  showToast: (msg: string) => void;
  scheduleSearch: (query: string) => void;
}): HTMLDivElement | null {
  const {
    doc,
    state,
    transport,
    controller,
    dispatch,
    showToast,
    scheduleSearch,
  } = options;
  const closeModal = (): void => {
    dispatch({ type: "set-modal", modal: "none" });
  };

  if (state.activeModal === "bell") {
    return renderBellModal(doc, state, {
      onClose: closeModal,
      onToggleFocus: () => dispatch({ type: "toggle-focus-mute" }),
      onSelectTab: (tab) => {
        dispatch({ type: "set-bell-tab", tab });
        if (tab === "threads") void controller.refreshThreads();
      },
      onSelectThreadFilter: (filter) =>
        dispatch({ type: "set-thread-filter", filter }),
      onOpenNotification: controller.openNotificationItem,
      onSelectThread: (id) => dispatch({ type: "set-active-thread", id }),
      onReplyThread: (threadId, text) => {
        void transport
          .addThreadMessage(state.targetId, threadId, text)
          .then((thread) => dispatch({ type: "upsert-thread", thread }))
          .catch(() => showToast("Reply failed."));
      },
      onAgreeThread: (threadId) => {
        void transport
          .agreeThread(state.targetId, threadId)
          .then((thread) => dispatch({ type: "upsert-thread", thread }))
          .catch(() => showToast("Could not resolve thread."));
      },
      onJumpToThread: controller.jumpToThreadAnchor,
    });
  }
  if (state.activeModal === "search") {
    return renderSearchModal(doc, state, {
      onClose: closeModal,
      onQueryChange: (query) => {
        dispatch({ type: "set-search-query", query });
        scheduleSearch(query);
      },
      onSelectNamespace: (namespace) => {
        dispatch({ type: "set-search-namespace", namespace });
        void controller.runSearch(state.searchQuery, namespace);
      },
      onOpenHit: (hit) => {
        closeModal();
        navigateIfSafe(hit.document.href);
      },
      onCurateHit: (docId, action) => {
        void transport
          .setSearchCuration(docId, action)
          .then(() =>
            controller.runSearch(state.searchQuery, state.searchNamespace),
          )
          .catch(() => showToast("Search curation failed."));
      },
    });
  }
  if (state.activeModal === "send") {
    return renderSendModal(doc, state, {
      onClose: closeModal,
      onSelectIntent: (intent) => dispatch({ type: "set-intent", intent }),
      onSummaryChange: (summary) =>
        dispatch({ type: "set-send-summary", summary }),
      onToggleLooksGood: (value) => dispatch({ type: "set-looks-good", value }),
      onRemoveDraft: (id) => dispatch({ type: "remove-draft", id }),
      onRemoveAttachment: (id) => dispatch({ type: "remove-attachment", id }),
      onUploadFiles: (files) => {
        void controller.uploadFiles(files);
      },
      onSubmit: () => {
        void controller.submitSend();
      },
    });
  }
  if (state.activeModal === "composer") {
    return renderComposerModal(doc, state, {
      onClose: closeModal,
      onSelectMode: (mode) => dispatch({ type: "set-composer-mode", mode }),
      onTextChange: (text) => dispatch({ type: "set-composer-text", text }),
      onClearDrawing: () =>
        dispatch({ type: "set-pending-drawing", drawing: null }),
      onSubmit: () => {
        void controller.submitComposer();
      },
    });
  }
  if (state.activeModal === "handoff") {
    return renderHandoffModal(doc, state, {
      onClose: closeModal,
      onCopyAgain: controller.copyHandoff,
    });
  }
  return null;
}

function bindThemeSync(options: {
  host: HTMLElement;
  getTheme: () => Partial<ThemeConfig>;
  applyTheme: (patch: Partial<ThemeConfig>) => void;
}): () => void {
  const onThemeEvent = (evt: Event): void => {
    const patch = parseThemeEventDetail(evt);
    if (patch) options.applyTheme(patch);
  };
  globalThis.addEventListener?.("pair:theme", onThemeEvent);

  const colorQuery =
    typeof globalThis.matchMedia === "function"
      ? globalThis.matchMedia("(prefers-color-scheme: dark)")
      : null;
  const onColorChange = (): void => {
    const mode = options.getTheme().mode;
    if (!mode || mode === "system") {
      options.host.dataset.mode = resolveColorMode(mode);
    }
  };
  colorQuery?.addEventListener?.("change", onColorChange);

  return () => {
    globalThis.removeEventListener?.("pair:theme", onThemeEvent);
    colorQuery?.removeEventListener?.("change", onColorChange);
  };
}

export function mountPairOverlay(
  options: MountOverlayOptions = {},
): MountedOverlay {
  const doc = options.doc ?? globalThis.document;
  const storage = getSafeSessionStorage();
  const transport =
    options.transport ?? createOverlayTransport({ apiBase: options.apiBase });

  const hostHandle = attachOverlayHost(doc);
  const styleEl = createEl(doc, "style");
  const rootLayer = createEl(doc, "div", { className: "pair-root" });
  const dockZone = createEl(doc, "div", { className: "dock-zone" });
  rootLayer.append(dockZone);
  hostHandle.shadowRoot.append(styleEl, rootLayer);

  let currentTheme: Partial<ThemeConfig> = options.theme ?? {};
  const applyTheme = (theme: Partial<ThemeConfig>): void => {
    currentTheme = { ...currentTheme, ...theme };
    styleEl.textContent = buildOverlayCss(currentTheme);
    hostHandle.host.dataset.mode = resolveColorMode(currentTheme.mode);
  };
  applyTheme(currentTheme);

  let state = createInitialState({
    targetId: options.targetId,
    title: options.title ?? (doc.title || "Artifact"),
    revision: options.revision,
    namespace: options.namespace,
    agentName: options.agentName,
    commentOn: readCommentOnStorage(storage),
    liveness: options.liveness,
    phase: options.phase,
  });

  let activeCapture: RegionCaptureHandle | null = null;
  let stageRegion: CaptureRect | null = null;
  let stageOverlayNode: HTMLDivElement | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

  const dispatch = (action: OverlayAction): void => {
    const prevCommentOn = state.commentOn;
    state = reduceOverlayState(state, action);
    if (state.commentOn !== prevCommentOn) {
      writeCommentOnStorage(storage, state.commentOn);
    }
    render();
  };

  const showToast = (message: string): void => {
    dispatch({ type: "set-toast", message });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dispatch({ type: "set-toast", message: null });
    }, 2600);
  };

  const controller = createOverlayController({
    doc,
    rootLayer,
    transport,
    getState: () => state,
    dispatch,
    showToast,
  });

  const scheduleSearch = (query: string): void => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      void controller.runSearch(query, state.searchNamespace);
    }, 120);
  };

  const beginRegionCapture = (initialPoint?: {
    x: number;
    y: number;
  }): void => {
    activeCapture?.cancel();
    dispatch({ type: "set-modal", modal: "none" });
    activeCapture = startRegionCapture({
      doc,
      container: rootLayer,
      initialPoint,
      onCaptured: (rect) => {
        activeCapture = null;
        stageRegion = rect;
        dispatch({ type: "set-modal", modal: "stage" });
      },
      onCancel: () => {
        activeCapture = null;
      },
    });
  };

  const toggleSearch = (): void => {
    const next = state.activeModal === "search" ? "none" : "search";
    dispatch({ type: "set-modal", modal: next });
    if (next === "search") {
      void controller.runSearch(state.searchQuery, state.searchNamespace);
    }
  };

  const toggleBell = (): void => {
    const next = state.activeModal === "bell" ? "none" : "bell";
    dispatch({ type: "set-modal", modal: next });
    if (next === "bell") {
      void controller.refreshNotifications();
      void controller.refreshThreads();
    }
  };

  const render = (): void => {
    dockZone.style.setProperty("--dock-x", `${state.position.x}px`);
    dockZone.style.setProperty("--dock-y", `${state.position.y}px`);
    clearChildren(dockZone);

    stageOverlayNode?.remove();
    stageOverlayNode = null;

    if (state.activeModal === "stage" && stageRegion) {
      stageOverlayNode = renderStageModal({
        doc,
        region: stageRegion,
        route: globalThis.location?.pathname,
        onAttach: (drawing) => {
          stageRegion = null;
          dispatch({ type: "set-pending-drawing", drawing });
          dispatch({
            type: "open-composer",
            mode: "note",
            anchor: drawing.anchor,
          });
          showToast("Drawing attached to composer.");
        },
        onClose: () => {
          stageRegion = null;
          dispatch({ type: "set-modal", modal: "none" });
        },
      });
      rootLayer.append(stageOverlayNode);
    }

    const { toast, pill, dock } = renderDockElements({
      doc,
      zone: dockZone,
      state,
      handlers: {
        onToggleFold: () => dispatch({ type: "toggle-collapsed" }),
        onToggleComment: () => dispatch({ type: "toggle-comment" }),
        onStartScreenshot: () => beginRegionCapture(),
        onOpenGeneralNote: () =>
          dispatch({
            type: "open-composer",
            mode: "note",
            anchor: { type: "page", route: globalThis.location?.pathname },
          }),
        onToggleSearch: toggleSearch,
        onToggleBell: toggleBell,
        onToggleSend: () =>
          dispatch({
            type: "set-modal",
            modal: state.activeModal === "send" ? "none" : "send",
          }),
        onCopyHandoff: controller.copyHandoff,
        onMoveDock: (position) => dispatch({ type: "set-position", position }),
      },
    });

    const modalEl = renderActiveModalElement({
      doc,
      state,
      transport,
      controller,
      dispatch,
      showToast,
      scheduleSearch,
    });
    if (toast) dockZone.append(toast);
    if (modalEl) dockZone.append(modalEl);
    if (pill) dockZone.append(pill);
    dockZone.append(dock);
  };

  render();

  const onKeyDown = (evt: KeyboardEvent): void => {
    handleOverlayKeydown({
      evt,
      state,
      actions: {
        isCapturingRegion: () => activeCapture !== null,
        abortRegionCapture: () => activeCapture?.cancel(),
        closeModal: () => dispatch({ type: "set-modal", modal: "none" }),
        toggleSearch,
        submitSend: () => {
          void controller.submitSend();
        },
        toggleComment: () => dispatch({ type: "toggle-comment" }),
        startScreenshot: () => beginRegionCapture(),
        jumpUnread: controller.jumpUnread,
      },
    });
  };
  doc.addEventListener("keydown", onKeyDown, true);

  const detachHost = attachHostInteractions({
    doc,
    layer: rootLayer,
    getState: () => state,
    isCapturingRegion: () => activeCapture !== null,
    onAnchorSelected: (anchor) => {
      dispatch({ type: "open-composer", mode: "note", anchor });
    },
    onShiftDragStart: (point) => beginRegionCapture(point),
  });

  const detachTheme = bindThemeSync({
    host: hostHandle.host,
    getTheme: () => currentTheme,
    applyTheme,
  });

  const disconnectSse = transport.connectEvents({
    onConfigUpdated: (theme) => applyTheme(theme),
    onNotificationCreated: (item) =>
      dispatch({ type: "upsert-notification", item }),
    onThreadUpdated: (targetId, thread) => {
      if (targetId === state.targetId) {
        dispatch({ type: "upsert-thread", thread });
        controller.recomputeOffscreenThreads();
      }
    },
    onLivenessUpdated: (targetId, liveness) => {
      if (targetId === state.targetId) {
        dispatch({ type: "set-liveness", liveness });
      }
    },
  });

  void transport
    .getConfig()
    .then((theme) => {
      if (theme) applyTheme(theme);
    })
    .catch(() => {});
  void controller.refreshNotifications();
  void controller.refreshThreads();

  const destroy = (): void => {
    if (toastTimer) clearTimeout(toastTimer);
    if (searchTimer) clearTimeout(searchTimer);
    activeCapture?.cancel();
    disconnectSse();
    detachHost();
    detachTheme();
    doc.removeEventListener("keydown", onKeyDown, true);
    hostHandle.destroy();
  };

  return {
    host: hostHandle.host,
    shadowRoot: hostHandle.shadowRoot,
    getState: () => state,
    dispatch,
    applyTheme,
    destroy,
  };
}
