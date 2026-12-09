import { buildRegionAnchor } from "./anchors.ts";
import { createCloseButton, createEl, createIcon } from "./dom-utils.ts";
import type { IconName } from "./icons.ts";
import type { PendingDrawingDraft } from "./state.ts";

export interface CaptureRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface RegionCaptureHandle {
  cancel(): void;
}

export interface StartRegionCaptureOptions {
  readonly doc: Document;
  readonly container: Element;
  readonly initialPoint?: { readonly x: number; readonly y: number };
  readonly onCaptured: (rect: CaptureRect) => void;
  readonly onCancel: () => void;
}

type DrawingTool = "pen" | "rect" | "arrow" | "text";

interface Point {
  readonly x: number;
  readonly y: number;
}

type DrawOp =
  | {
      readonly kind: "pen";
      readonly color: string;
      readonly points: readonly Point[];
    }
  | {
      readonly kind: "rect";
      readonly color: string;
      readonly start: Point;
      readonly end: Point;
    }
  | {
      readonly kind: "arrow";
      readonly color: string;
      readonly start: Point;
      readonly end: Point;
    }
  | {
      readonly kind: "text";
      readonly color: string;
      readonly point: Point;
      readonly label: string;
    };

export interface StageModalOptions {
  readonly doc: Document;
  readonly region: CaptureRect;
  readonly route?: string;
  readonly onAttach: (draft: PendingDrawingDraft) => void;
  readonly onClose: () => void;
}

const STAGE_COLORS = [
  { id: "accent", label: "Blue", hex: "#1e66f5" },
  { id: "red", label: "Red", hex: "#d20f39" },
  { id: "note", label: "Amber", hex: "#df8e1d" },
  { id: "ok", label: "Green", hex: "#40a02b" },
] as const;

const TOOL_BUTTONS: readonly {
  id: DrawingTool;
  label: string;
  icon: IconName;
}[] = [
  { id: "pen", label: "Pen", icon: "pen" },
  { id: "rect", label: "Rectangle", icon: "rect" },
  { id: "arrow", label: "Arrow", icon: "arrow" },
  { id: "text", label: "Text", icon: "text" },
];

function computeRect(start: Point, end: Point): CaptureRect {
  return {
    x: Math.round(Math.min(start.x, end.x)),
    y: Math.round(Math.min(start.y, end.y)),
    width: Math.round(Math.abs(end.x - start.x)),
    height: Math.round(Math.abs(end.y - start.y)),
  };
}

function updateBoxStyle(box: HTMLElement, rect: CaptureRect): void {
  box.style.left = `${rect.x}px`;
  box.style.top = `${rect.y}px`;
  box.style.width = `${rect.width}px`;
  box.style.height = `${rect.height}px`;
  box.hidden = rect.width < 2 || rect.height < 2;
}

export function startRegionCapture(
  options: StartRegionCaptureOptions,
): RegionCaptureHandle {
  const { doc, container, onCaptured, onCancel } = options;
  const backdrop = createEl(doc, "div", {
    className: "capture-backdrop",
    attrs: { "data-pair-capture": "1" },
  });
  const box = createEl(doc, "div", { className: "capture-box" });
  box.hidden = true;
  const hint = createEl(doc, "div", {
    className: "capture-hint",
    text: "Drag to capture a region · Esc to cancel",
  });
  backdrop.append(box, hint);
  container.append(backdrop);

  let startPoint: Point | null = options.initialPoint ?? null;
  let currentRect: CaptureRect | null = null;
  let closed = false;

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    doc.removeEventListener("pointermove", onMove, true);
    doc.removeEventListener("pointerup", onUp, true);
    doc.removeEventListener("keydown", onKey, true);
  };

  const onDown = (evt: PointerEvent): void => {
    evt.preventDefault();
    startPoint = { x: evt.clientX, y: evt.clientY };
    currentRect = computeRect(startPoint, startPoint);
    updateBoxStyle(box, currentRect);
  };

  const onMove = (evt: PointerEvent): void => {
    if (!startPoint) return;
    currentRect = computeRect(startPoint, { x: evt.clientX, y: evt.clientY });
    updateBoxStyle(box, currentRect);
  };

  const onUp = (evt: PointerEvent): void => {
    if (!startPoint) return;
    const finalRect = computeRect(startPoint, {
      x: evt.clientX,
      y: evt.clientY,
    });
    cleanup();
    if (finalRect.width >= 8 && finalRect.height >= 8) {
      onCaptured(finalRect);
    } else {
      onCancel();
    }
  };

  const onKey = (evt: KeyboardEvent): void => {
    if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopPropagation();
      cleanup();
      onCancel();
    }
  };

  backdrop.addEventListener("pointerdown", onDown);
  doc.addEventListener("pointermove", onMove, true);
  doc.addEventListener("pointerup", onUp, true);
  doc.addEventListener("keydown", onKey, true);

  return {
    cancel(): void {
      if (closed) return;
      cleanup();
      onCancel();
    },
  };
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  start: Point,
  end: Point,
): void {
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const head = 12;
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);
  ctx.lineTo(
    end.x - head * Math.cos(angle - Math.PI / 6),
    end.y - head * Math.sin(angle - Math.PI / 6),
  );
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(
    end.x - head * Math.cos(angle + Math.PI / 6),
    end.y - head * Math.sin(angle + Math.PI / 6),
  );
  ctx.stroke();
}

function renderSingleOp(ctx: CanvasRenderingContext2D, op: DrawOp): void {
  ctx.strokeStyle = op.color;
  ctx.fillStyle = op.color;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (op.kind === "pen" && op.points.length > 0) {
    const first = op.points[0];
    if (!first) return;
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < op.points.length; i += 1) {
      const pt = op.points[i];
      if (pt) ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
    return;
  }
  if (op.kind === "rect") {
    ctx.strokeRect(
      op.start.x,
      op.start.y,
      op.end.x - op.start.x,
      op.end.y - op.start.y,
    );
    return;
  }
  if (op.kind === "arrow") {
    drawArrow(ctx, op.start, op.end);
    return;
  }
  if (op.kind === "text") {
    ctx.font = "600 14px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(op.label, op.point.x, op.point.y);
  }
}

function paintCanvasBackground(options: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  region: CaptureRect;
}): void {
  const { ctx, width, height, region } = options;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#f8f9fb";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "rgba(76, 79, 105, 0.12)";
  ctx.lineWidth = 1;
  for (let x = 24; x < width; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 24; y < height; y += 24) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.fillStyle = "#6c6f85";
  ctx.font = "500 11px ui-monospace, monospace";
  ctx.fillText(
    `Region ${region.width}x${region.height} at (${region.x}, ${region.y})`,
    12,
    20,
  );
}

function canvasPointFromEvent(
  canvas: HTMLCanvasElement,
  evt: PointerEvent,
): Point {
  const bounds = canvas.getBoundingClientRect();
  const scaleX = bounds.width > 0 ? canvas.width / bounds.width : 1;
  const scaleY = bounds.height > 0 ? canvas.height / bounds.height : 1;
  return {
    x: (evt.clientX - bounds.left) * scaleX,
    y: (evt.clientY - bounds.top) * scaleY,
  };
}

function createStageCanvas(
  doc: Document,
  region: CaptureRect,
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const width = Math.min(620, Math.max(280, region.width));
  const height = Math.min(380, Math.max(180, region.height));
  const canvas = createEl(doc, "canvas", {
    className: "stage-canvas",
    attrs: { width: String(width), height: String(height) },
  });
  return { canvas, width, height };
}

export function renderStageModal(options: StageModalOptions): HTMLDivElement {
  const { doc, region, route, onAttach, onClose } = options;
  const { canvas, width, height } = createStageCanvas(doc, region);
  const ctx = canvas.getContext("2d");

  let tool: DrawingTool = "pen";
  let color: string = STAGE_COLORS[0].hex;
  const ops: DrawOp[] = [];
  let previewOp: DrawOp | null = null;
  let activePoints: Point[] = [];
  let dragStart: Point | null = null;

  const redraw = (): void => {
    if (!ctx) return;
    paintCanvasBackground({ ctx, width, height, region });
    for (const op of ops) renderSingleOp(ctx, op);
    if (previewOp) renderSingleOp(ctx, previewOp);
  };
  redraw();

  const textInput = createEl(doc, "input", {
    className: "field",
    attrs: {
      type: "text",
      placeholder: "Text label (when Text tool is active)",
      "aria-label": "Canvas text label",
    },
  });
  textInput.style.maxWidth = "210px";
  textInput.style.height = "28px";
  textInput.style.padding = "2px 8px";

  const toolEls: HTMLButtonElement[] = [];
  const syncToolSelection = (): void => {
    for (const btn of toolEls) {
      btn.setAttribute("aria-pressed", String(btn.dataset.tool === tool));
    }
  };

  const toolsBar = createEl(doc, "div", { className: "stage-tools" });
  for (const def of TOOL_BUTTONS) {
    const btn = createEl(doc, "button", {
      className: "chip",
      attrs: {
        type: "button",
        "data-tool": def.id,
        "aria-pressed": String(def.id === tool),
        title: def.label,
      },
      children: [
        createIcon(doc, def.icon),
        createEl(doc, "span", { text: def.label }),
      ],
    });
    btn.addEventListener("click", () => {
      tool = def.id;
      syncToolSelection();
    });
    toolEls.push(btn);
    toolsBar.append(btn);
  }

  for (const swatch of STAGE_COLORS) {
    const swBtn = createEl(doc, "button", {
      className: "chip",
      attrs: {
        type: "button",
        "aria-label": swatch.label,
        "aria-pressed": String(swatch.hex === color),
      },
    });
    swBtn.style.background = swatch.hex;
    swBtn.style.width = "22px";
    swBtn.style.height = "22px";
    swBtn.style.padding = "0";
    swBtn.addEventListener("click", () => {
      color = swatch.hex;
    });
    toolsBar.append(swBtn);
  }

  const undoBtn = createEl(doc, "button", {
    className: "btn sm",
    attrs: { type: "button", title: "Undo" },
    children: [
      createIcon(doc, "undo"),
      createEl(doc, "span", { text: "Undo" }),
    ],
  });
  undoBtn.addEventListener("click", () => {
    ops.pop();
    redraw();
  });

  const clearBtn = createEl(doc, "button", {
    className: "btn sm",
    attrs: { type: "button", title: "Clear" },
    children: [
      createIcon(doc, "trash"),
      createEl(doc, "span", { text: "Clear" }),
    ],
  });
  clearBtn.addEventListener("click", () => {
    ops.length = 0;
    previewOp = null;
    redraw();
  });

  toolsBar.append(textInput, undoBtn, clearBtn);

  canvas.addEventListener("pointerdown", (evt) => {
    const pt = canvasPointFromEvent(canvas, evt);
    if (tool === "text") {
      const label = textInput.value.trim() || "Note";
      ops.push({ kind: "text", color, point: pt, label });
      redraw();
      return;
    }
    dragStart = pt;
    if (tool === "pen") {
      activePoints = [pt];
      previewOp = { kind: "pen", color, points: activePoints };
    }
  });

  canvas.addEventListener("pointermove", (evt) => {
    if (!dragStart) return;
    const pt = canvasPointFromEvent(canvas, evt);
    if (tool === "pen") {
      activePoints = [...activePoints, pt];
      previewOp = { kind: "pen", color, points: activePoints };
    } else if (tool === "rect") {
      previewOp = { kind: "rect", color, start: dragStart, end: pt };
    } else if (tool === "arrow") {
      previewOp = { kind: "arrow", color, start: dragStart, end: pt };
    }
    redraw();
  });

  const finishStroke = (): void => {
    if (!dragStart) return;
    if (previewOp) ops.push(previewOp);
    dragStart = null;
    previewOp = null;
    activePoints = [];
    redraw();
  };
  canvas.addEventListener("pointerup", finishStroke);
  canvas.addEventListener("pointerleave", finishStroke);

  const attachBtn = createEl(doc, "button", {
    className: "btn primary",
    text: "Attach drawing",
    attrs: { type: "button" },
  });
  attachBtn.addEventListener("click", () => {
    let dataUrl = "";
    try {
      dataUrl = canvas.toDataURL("image/png");
    } catch {
      dataUrl = "data:image/png;base64,";
    }
    onAttach({
      dataUrl,
      width,
      height,
      anchor: buildRegionAnchor({ rect: region, route }),
    });
  });

  const cancelBtn = createEl(doc, "button", {
    className: "btn quiet",
    text: "Cancel",
    attrs: { type: "button" },
  });
  cancelBtn.addEventListener("click", onClose);

  const header = createEl(doc, "div", {
    className: "sheet-h",
    children: [
      createEl(doc, "b", { text: "Annotate screenshot" }),
      createCloseButton(doc, onClose),
    ],
  });
  const canvasWrap = createEl(doc, "div", {
    className: "stage-canvas-wrap",
    children: [canvas],
  });
  const footer = createEl(doc, "div", {
    className: "sheet-f",
    children: [cancelBtn, attachBtn],
  });
  const card = createEl(doc, "div", {
    className: "stage-card",
    attrs: { role: "dialog", "aria-label": "Screenshot annotation stage" },
    children: [header, toolsBar, canvasWrap, footer],
  });
  return createEl(doc, "div", {
    className: "stage-backdrop",
    children: [card],
  });
}
