import { getInnerScrollPane } from "./dom.ts";

interface EdgeConfig {
  readonly key: string;
  readonly variable: string;
  readonly rest: number;
}

const PAGE_EDGE: EdgeConfig = {
  key: "pair:page-width",
  variable: "--page-width",
  rest: 1160,
};

const SIDEBAR_EDGE: EdgeConfig = {
  key: "pair:sidebar-width",
  variable: "--sidebar-saved",
  rest: 224,
};

const SIDEBAR_WIDEST = 400;
const SNAP_PX = 24;
const TAB_ROOM_PX = 6;

function clamped(width: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(width)));
}

function pageWidthAt(x: number, windowWidth: number): number {
  if (x <= SNAP_PX || x >= windowWidth - SNAP_PX) return windowWidth;
  return clamped(
    2 * Math.abs(x - windowWidth / 2),
    PAGE_EDGE.rest,
    windowWidth,
  );
}

function sidebarWidthAt(x: number, bodyLeft: number): number {
  return clamped(x - bodyLeft, SIDEBAR_EDGE.rest, SIDEBAR_WIDEST);
}

function savedPageWidth(): number | null {
  try {
    const value = Number(window.localStorage.getItem(PAGE_EDGE.key));
    return Number.isInteger(value) && value >= PAGE_EDGE.rest + 1
      ? value
      : null;
  } catch {
    return null;
  }
}

function saveEdgeWidth(edge: EdgeConfig, width: number): void {
  try {
    if (width === edge.rest) window.localStorage.removeItem(edge.key);
    else window.localStorage.setItem(edge.key, String(width));
  } catch {}
}

function applyEdgeWidth(edge: EdgeConfig, width: number): void {
  const root = document.documentElement;
  if (width === edge.rest) root.style.removeProperty(edge.variable);
  else root.style.setProperty(edge.variable, `${width}px`);
}

function keepPlace(): () => void {
  const middle = window.innerHeight / 2;
  const tsxPage = document.querySelector("#__pair_tsx_root__ .pk-page");
  const blocks = tsxPage
    ? Array.from(tsxPage.children)
    : Array.from(document.querySelectorAll(".pair-doc > *"));
  const block = blocks.find(
    (child) => child.getBoundingClientRect().bottom > middle,
  );
  if (!block) return () => {};
  const top = block.getBoundingClientRect().top;
  return (): void => {
    const delta = block.getBoundingClientRect().top - top;
    const pane = getInnerScrollPane();
    if (pane) {
      pane.scrollTop += delta;
      return;
    }
    window.scrollBy(0, delta);
  };
}

interface GripOptions {
  readonly kind: "page" | "side";
  readonly edge: EdgeConfig;
  readonly widthAt: (x: number) => number;
  readonly setWidth: (width: number) => void;
}

function bindGripDrag(
  grip: HTMLElement,
  event: PointerEvent,
  options: GripOptions,
): void {
  const root = document.documentElement;
  let captured = false;
  try {
    grip.setPointerCapture(event.pointerId);
    captured = true;
  } catch {
    // Fall back to window listeners if pointer capture fails.
  }
  grip.classList.add("active");
  root.dataset.edgeDrag = options.kind;
  let width: number | null = null;
  let ended = false;
  const restore = keepPlace();

  const move = (moveEvent: PointerEvent): void => {
    if (width === null && moveEvent.clientX === event.clientX) return;
    width = options.widthAt(moveEvent.clientX);
    options.setWidth(width);
    restore();
  };

  const finish = (): void => {
    if (ended) return;
    ended = true;
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("lostpointercapture", finish);
    grip.removeEventListener("pointercancel", finish);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    window.removeEventListener("blur", finish);
    grip.classList.remove("active");
    delete root.dataset.edgeDrag;
    if (width !== null) saveEdgeWidth(options.edge, width);
  };

  if (captured) {
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", finish, { once: true });
    grip.addEventListener("pointercancel", finish, { once: true });
  } else {
    window.addEventListener("pointermove", move);
  }
  window.addEventListener("pointerup", finish, { once: true });
  window.addEventListener("pointercancel", finish, { once: true });
  window.addEventListener("blur", finish, { once: true });
}

function installGrip(grip: Element | null, options: GripOptions): void {
  if (!(grip instanceof HTMLElement)) return;
  const root = document.documentElement;
  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    bindGripDrag(grip, event, options);
  });
  grip.addEventListener("dblclick", () => {
    const restore = keepPlace();
    root.dataset.edgeDrag = options.kind;
    options.setWidth(options.edge.rest);
    root.getBoundingClientRect();
    restore();
    delete root.dataset.edgeDrag;
    saveEdgeWidth(options.edge, options.edge.rest);
  });
}

export function installEdges(appBody: HTMLElement | null): () => void {
  const root = document.documentElement;
  let pageWidth = savedPageWidth() ?? PAGE_EDGE.rest;
  const syncFull = (): void => {
    root.toggleAttribute(
      "data-page-full",
      window.innerWidth - pageWidth < TAB_ROOM_PX,
    );
  };
  const setPageWidth = (width: number): void => {
    pageWidth = width;
    applyEdgeWidth(PAGE_EDGE, width);
    syncFull();
  };
  syncFull();
  window.addEventListener("resize", syncFull);
  for (const side of ["left", "right"]) {
    installGrip(document.querySelector(`.pair-grip.${side}`), {
      kind: "page",
      edge: PAGE_EDGE,
      widthAt: (x) => pageWidthAt(x, window.innerWidth),
      setWidth: setPageWidth,
    });
  }
  installGrip(document.querySelector(".pair-grip.side"), {
    kind: "side",
    edge: SIDEBAR_EDGE,
    widthAt: (x) => {
      const left = appBody ? appBody.getBoundingClientRect().left : 0;
      return sidebarWidthAt(x, left);
    },
    setWidth: (width) => applyEdgeWidth(SIDEBAR_EDGE, width),
  });
  return (): void => {
    const restore = keepPlace();
    root.dataset.edgeDrag = "page";
    setPageWidth(PAGE_EDGE.rest);
    applyEdgeWidth(SIDEBAR_EDGE, SIDEBAR_EDGE.rest);
    root.getBoundingClientRect();
    restore();
    delete root.dataset.edgeDrag;
    saveEdgeWidth(PAGE_EDGE, PAGE_EDGE.rest);
    saveEdgeWidth(SIDEBAR_EDGE, SIDEBAR_EDGE.rest);
  };
}
