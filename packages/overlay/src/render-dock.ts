import { createEl, createIcon } from "./dom-utils.ts";
import type { IconName } from "./icons.ts";
import {
  clampDockPosition,
  getBellUnreadCount,
  getSendDraftCount,
} from "./state.ts";
import type { DockPosition, OverlayState } from "./state.ts";

export interface DockRenderHandlers {
  readonly onToggleFold: () => void;
  readonly onToggleComment: () => void;
  readonly onStartScreenshot: () => void;
  readonly onOpenGeneralNote: () => void;
  readonly onToggleSearch: () => void;
  readonly onToggleBell: () => void;
  readonly onToggleSend: () => void;
  readonly onCopyHandoff: () => void;
  readonly onMoveDock: (position: DockPosition) => void;
}

export interface RenderDockOptions {
  readonly doc: Document;
  readonly zone: HTMLElement;
  readonly state: OverlayState;
  readonly handlers: DockRenderHandlers;
}

function readViewportSize(): { width: number; height: number } {
  return {
    width: globalThis.innerWidth || 1280,
    height: globalThis.innerHeight || 800,
  };
}

function attachDockDrag(options: {
  grip: HTMLButtonElement;
  zone: HTMLElement;
  initialPos: DockPosition;
  onMove: (pos: DockPosition) => void;
  onClick: () => void;
}): void {
  const { grip, zone, initialPos, onMove, onClick } = options;
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let dragged = false;
  let latestPos: DockPosition = initialPos;

  grip.addEventListener("pointerdown", (evt) => {
    if (evt.button !== 0) return;
    pointerId = evt.pointerId;
    startX = evt.clientX;
    startY = evt.clientY;
    dragged = false;
    latestPos = initialPos;
    if (typeof grip.setPointerCapture === "function") {
      grip.setPointerCapture(evt.pointerId);
    }
  });

  grip.addEventListener("pointermove", (evt) => {
    if (pointerId !== evt.pointerId) return;
    const dx = evt.clientX - startX;
    const dy = evt.clientY - startY;
    if (!dragged && Math.hypot(dx, dy) < 5) return;
    dragged = true;
    zone.classList.add("dragging");
    latestPos = clampDockPosition({
      position: { x: initialPos.x + dx, y: initialPos.y + dy },
      viewport: readViewportSize(),
    });
    zone.style.setProperty("--dock-x", `${latestPos.x}px`);
    zone.style.setProperty("--dock-y", `${latestPos.y}px`);
  });

  const endDrag = (evt: PointerEvent): void => {
    if (pointerId !== evt.pointerId) return;
    pointerId = null;
    zone.classList.remove("dragging");
    if (dragged) {
      onMove(latestPos);
    } else {
      onClick();
    }
  };
  grip.addEventListener("pointerup", endDrag);
  grip.addEventListener("pointercancel", endDrag);
}

function createDockIconButton(options: {
  doc: Document;
  icon: IconName;
  label: string;
  key: string;
  active: boolean;
  extraClass?: string;
  ariaPressed?: boolean;
  onClick: () => void;
  badge?: Node | null;
}): HTMLButtonElement {
  const classes = ["db"];
  if (options.extraClass) classes.push(options.extraClass);
  if (options.active) classes.push("on");
  const attrs: Record<string, string> = {
    type: "button",
    "aria-label": options.label,
    title: options.label,
    "data-pair-btn": options.key,
  };
  if (options.ariaPressed !== undefined) {
    attrs["aria-pressed"] = String(options.ariaPressed);
  }
  const children: Node[] = [createIcon(options.doc, options.icon)];
  if (options.badge) children.push(options.badge);
  const btn = createEl(options.doc, "button", {
    className: classes.join(" "),
    attrs,
    children,
  });
  btn.addEventListener("click", options.onClick);
  return btn;
}

function createSendButton(
  doc: Document,
  draftCount: number,
  onClick: () => void,
): HTMLButtonElement {
  const children: (Node | string)[] = ["Send"];
  if (draftCount > 0) {
    children.push(
      createEl(doc, "span", {
        className: "cnt",
        text: String(draftCount),
        attrs: { "data-pair-send-count": String(draftCount) },
      }),
    );
  }
  const btn = createEl(doc, "button", {
    className: "db send",
    attrs: {
      type: "button",
      "aria-label": `Send (${draftCount} drafts)`,
      title: "Send feedback",
      "data-pair-btn": "send",
    },
    children,
  });
  btn.addEventListener("click", onClick);
  return btn;
}

function renderOfflinePill(
  doc: Document,
  state: OverlayState,
  onCopyHandoff: () => void,
): HTMLDivElement | null {
  if (state.collapsed || state.liveness === "live") return null;
  const labelText =
    state.liveness === "archived" ? "Archived session " : "No live agent ";
  const subText = state.handoffCopied
    ? "· handoff copied"
    : "· notes stay as drafts";

  const copyBtn = createEl(doc, "button", {
    className: "pill-btn",
    attrs: { type: "button", "data-pair-handoff": "1" },
    children: [
      createIcon(doc, state.handoffCopied ? "check" : "copy"),
      createEl(doc, "span", {
        text: state.handoffCopied ? "Copied" : "Copy handoff",
      }),
    ],
  });
  copyBtn.addEventListener("click", onCopyHandoff);

  const txt = createEl(doc, "span", {
    className: "txt",
    children: [
      doc.createTextNode(labelText),
      createEl(doc, "small", { text: subText }),
    ],
  });

  return createEl(doc, "div", {
    className: "pill",
    attrs: { "data-pair-offline-pill": "1" },
    children: [createEl(doc, "span", { className: "dot" }), txt, copyBtn],
  });
}

export function renderDockElements(options: RenderDockOptions): {
  toast: HTMLDivElement | null;
  pill: HTMLDivElement | null;
  dock: HTMLDivElement;
} {
  const { doc, zone, state, handlers } = options;
  const unreadCount = getBellUnreadCount(state);
  const draftCount = getSendDraftCount(state);
  const foldLabel = state.collapsed ? "Expand dock" : "Fold or drag dock";

  const grip = createEl(doc, "button", {
    className: "db grip",
    attrs: { type: "button", "aria-label": foldLabel, title: foldLabel },
    children: [createIcon(doc, state.collapsed ? "right" : "down")],
  });
  attachDockDrag({
    grip,
    zone,
    initialPos: state.position,
    onMove: handlers.onMoveDock,
    onClick: handlers.onToggleFold,
  });

  const bellDot =
    unreadCount > 0
      ? createEl(doc, "span", {
          className: "bell-dot",
          attrs: { "data-pair-bell-dot": "1" },
        })
      : null;

  const dock = createEl(doc, "div", {
    className: state.collapsed ? "dock min" : "dock",
    attrs: {
      role: "toolbar",
      "aria-label": "Review dock",
      "data-pair-dock": "1",
    },
    children: [
      grip,
      createDockIconButton({
        doc,
        icon: "comment",
        label: "Comment mode (C)",
        key: "comment",
        active: state.commentOn,
        extraClass: "comment",
        ariaPressed: state.commentOn,
        onClick: handlers.onToggleComment,
      }),
      createDockIconButton({
        doc,
        icon: "camera",
        label: "Screenshot region (S)",
        key: "camera",
        active: state.activeModal === "stage",
        onClick: handlers.onStartScreenshot,
      }),
      createDockIconButton({
        doc,
        icon: "plus",
        label: "General note",
        key: "note",
        active: state.activeModal === "composer",
        onClick: handlers.onOpenGeneralNote,
      }),
      createDockIconButton({
        doc,
        icon: "search",
        label: "Search (Cmd/Ctrl+K)",
        key: "search",
        active: state.activeModal === "search",
        onClick: handlers.onToggleSearch,
      }),
      createDockIconButton({
        doc,
        icon: "bell",
        label: `Notifications (${unreadCount} unread)`,
        key: "bell",
        active: state.activeModal === "bell",
        onClick: handlers.onToggleBell,
        badge: bellDot,
      }),
      createEl(doc, "span", { className: "dock-sep" }),
      createSendButton(doc, draftCount, handlers.onToggleSend),
    ],
  });

  const toast = state.toast
    ? createEl(doc, "div", {
        className: "toast",
        text: state.toast,
        attrs: { role: "status" },
      })
    : null;

  const pill = renderOfflinePill(doc, state, handlers.onCopyHandoff);
  return { toast, pill, dock };
}
