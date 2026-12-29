import {
  useSyncExternalStore,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
} from "react";
import { createListenerSet } from "../state/storeUtils.ts";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import type {
  Anchor,
  Attachment,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readDefaultCommentMode } from "../state/overlayPrefs.ts";
import {
  IDLE_SURFACE,
  upsertAttachment,
  type PopoverSurface,
  type StageMode,
  type StageOrigin,
  type StageSurface,
  type SurfaceAction,
} from "../store/overlayStore.ts";
import { resolvePopoverTarget } from "../store/anchorReveal.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import {
  attachmentUrl,
  isAttachment,
  resolveTargetApiBase,
  type OverlayTransport,
} from "../transport.ts";
import { readViewportSize } from "../viewport.ts";
import {
  captureRegionToDataUrl,
  loadImageUrlToDataUrl,
  resolveRegionBackgroundColor,
} from "./capture.ts";
import { mermaidToScene } from "./mermaid.ts";
import { exportSceneToPngBase64 } from "./render.ts";
import {
  createBlankScene,
  fitSizeToViewport,
  isExcalidrawScene,
  type ExcalidrawScene,
  type ResizeOrigin,
  type SceneElement,
} from "./scene.ts";

type StageAttachStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "attaching" }
  | { readonly kind: "error"; readonly message: string };

let status: StageAttachStatus = { kind: "idle" };
const listeners = createListenerSet();

export const getStageAttachStatus = (): StageAttachStatus => status;

export function setStageAttachStatus(next: StageAttachStatus): void {
  if (next.kind === status.kind && next.kind !== "error") return;
  status = next;
  listeners.emit();
}

export const useStageAttachStatus = (): StageAttachStatus =>
  useSyncExternalStore(
    listeners.subscribe,
    getStageAttachStatus,
    getStageAttachStatus,
  );

export interface StageEnv {
  artifactId: string;
  apiBase: string;
  theme: PageTheme;
  feedback: FeedbackState;
  transport: OverlayTransport;
  dispatch: Dispatch<SurfaceAction>;
  readOnlyNotes?: boolean;
  onSendAttached?: (
    attachment: Attachment,
    replaceAttachmentId?: string,
  ) => void;
}

export type SheetStageOriginInput = Omit<
  Extract<StageOrigin, { kind: "sheet" }>,
  "kind"
>;

async function prepareRegionStage(
  info: { rect: BoxRect; mermaidSource?: string },
  theme: PageTheme,
): Promise<{ scene: ExcalidrawScene; altScene?: ExcalidrawScene }> {
  const fitted = fitSizeToViewport(
    {
      width: Math.max(1, Math.round(info.rect.width)),
      height: Math.max(1, Math.round(info.rect.height)),
    },
    { x: 32, y: 132 },
  );
  const width = Math.max(260, fitted.width);
  const height = Math.max(180, fitted.height);
  const backgroundColor = resolveRegionBackgroundColor(info.rect);
  const backgroundDataUrl = await captureRegionToDataUrl(info.rect);
  return {
    scene: createBlankScene({
      width,
      height,
      backgroundDataUrl,
      backgroundColor,
      backgroundRect: {
        x: Math.round((width - fitted.width) / 2),
        y: Math.round((height - fitted.height) / 2),
        w: fitted.width,
        h: fitted.height,
      },
    }),
    altScene: info.mermaidSource
      ? mermaidToScene(info.mermaidSource, theme)
      : undefined,
  };
}

function openCapturedStage(opts: {
  target: { rect: BoxRect; mermaidSource?: string };
  preferDiagram: boolean;
  origin: StageOrigin;
  env: StageEnv;
}): void {
  const { target, preferDiagram, origin, env } = opts;
  setStageAttachStatus({ kind: "idle" });
  void prepareRegionStage(target, env.theme).then((payload) => {
    const mode: StageMode =
      preferDiagram && payload.altScene ? "diagram" : "region";
    const scene =
      mode === "diagram" && payload.altScene ? payload.altScene : payload.scene;
    const blank = createBlankScene({
      width: scene.canvasWidth,
      height: scene.canvasHeight,
    });
    const scenes: Partial<Record<StageMode, ExcalidrawScene>> = {
      ...(payload.altScene ? { diagram: payload.altScene } : {}),
      region: payload.scene,
      blank,
    };
    env.dispatch({
      type: "set_surface",
      next: { kind: "stage", mode, scene, scenes, origin },
    });
  });
}

export function launchRegionStage(
  info: { anchor: Anchor; rect: BoxRect; mermaidSource?: string },
  env: StageEnv,
): void {
  env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
  openCapturedStage({
    target: info,
    preferDiagram: false,
    origin: {
      kind: "region",
      anchor: info.anchor,
      rect: info.rect,
      mode: env.readOnlyNotes ? "ask" : readDefaultCommentMode(),
    },
    env,
  });
}

export function launchBlankStage(
  origin: StageOrigin,
  dispatch: Dispatch<SurfaceAction>,
): void {
  setStageAttachStatus({ kind: "idle" });
  const blank = createBlankScene({ width: 520, height: 320 });
  dispatch({
    type: "set_surface",
    next: {
      kind: "stage",
      mode: "blank",
      scene: blank,
      scenes: { blank },
      origin,
    },
  });
}

function readTargetAnchor(
  target: NonNullable<ReturnType<typeof resolvePopoverTarget>>,
): Anchor {
  if (target.kind === "new") return target.anchor;
  return target.kind === "note" ? target.note.anchor : target.thread.anchor;
}

function resolveAnchorElement(
  popover: PopoverSurface,
  feedback: FeedbackState,
): { anchor: Anchor; el: Element } | null {
  const target = resolvePopoverTarget(
    popover.selection,
    feedback.notes,
    feedback.threads,
  );
  if (!target || typeof document === "undefined") return null;
  const anchor = readTargetAnchor(target);
  if (anchor.kind === "page") return null;
  const selector =
    anchor.kind === "region" ? anchor.hostSelector : anchor.selector;
  try {
    const el = document.querySelector(selector);
    return el instanceof Element ? { anchor, el } : null;
  } catch {
    return null;
  }
}

function findMermaidHost(
  el: Element,
): { host: Element; source: string } | null {
  const found =
    el.closest("[data-mermaid-source]") ??
    el.querySelector("[data-mermaid-source]");
  if (!found) return null;
  const source = found.getAttribute("data-mermaid-source")?.trim();
  return source ? { host: found, source } : null;
}

function resolveDiagramHost(el: Element): Element | null {
  const container = el.closest(
    '[data-diagram="mermaid"], [data-diagram], figure',
  );
  if (container) return container;
  return el.tagName.toLowerCase() === "svg" ? el : el.closest("svg");
}

function resolveStageRect(
  el: Element,
  hasDiagramHost: boolean,
  hasMermaid: boolean,
): BoxRect | null {
  const rect = el.getBoundingClientRect();
  const minDim = hasDiagramHost ? 1 : 24;
  if (rect.width >= minDim && rect.height >= minDim) return rect;
  return hasMermaid
    ? { left: rect.left, top: rect.top, width: 520, height: 320 }
    : null;
}

function resolvePopoverStageTarget(
  popover: PopoverSurface,
  feedback: FeedbackState,
): { rect: BoxRect; mermaidSource?: string } | null {
  const resolved = resolveAnchorElement(popover, feedback);
  if (!resolved) return null;
  const mermaid = findMermaidHost(resolved.el);
  const diagramHost = mermaid ? mermaid.host : resolveDiagramHost(resolved.el);
  if (!diagramHost && resolved.anchor.kind === "text") return null;
  const rect = resolveStageRect(
    diagramHost ?? resolved.el,
    Boolean(diagramHost),
    Boolean(mermaid),
  );
  return rect ? { rect, mermaidSource: mermaid?.source } : null;
}

export function launchPopoverDrawingStage(
  popover: PopoverSurface,
  env: StageEnv,
): void {
  const target = resolvePopoverStageTarget(popover, env.feedback);
  if (!target) {
    launchBlankStage({ kind: "popover", popover }, env.dispatch);
    return;
  }
  openCapturedStage({
    target,
    preferDiagram: true,
    origin: { kind: "popover", popover },
    env,
  });
}

function classifyEditableSceneMode(scene: ExcalidrawScene): StageMode {
  if (scene.backgroundDataUrl) return "region";
  const isDiagram = scene.elements.some(
    (el) =>
      el.id.startsWith("node-") ||
      el.id.startsWith("edge-") ||
      Boolean(el.fromId || el.toId),
  );
  return isDiagram ? "diagram" : "blank";
}

export function launchEditStage(
  attachment: Attachment,
  origin: Exclude<StageOrigin, { kind: "region" }>,
  env: StageEnv,
): void {
  setStageAttachStatus({ kind: "idle" });
  const apiBase =
    origin.kind === "sheet"
      ? resolveTargetApiBase(env.apiBase, origin.targetId)
      : env.apiBase;
  const loadScene = async (): Promise<ExcalidrawScene> => {
    if (isExcalidrawScene(attachment.scene)) return attachment.scene;
    const loaded = await loadImageUrlToDataUrl(
      attachmentUrl(attachment, apiBase),
    );
    const fitted = fitSizeToViewport(
      {
        width: loaded?.width ?? attachment.width ?? 480,
        height: loaded?.height ?? attachment.height ?? 320,
      },
      { x: 32, y: 132 },
    );
    return createBlankScene({
      width: Math.max(240, fitted.width),
      height: Math.max(160, fitted.height),
      backgroundDataUrl: loaded?.dataUrl,
    });
  };
  void loadScene().then((scene) => {
    const mode = classifyEditableSceneMode(scene);
    env.dispatch({
      type: "set_surface",
      next: {
        kind: "stage",
        mode,
        scene,
        scenes: { [mode]: scene },
        origin: { ...origin, replaceAttachmentId: attachment.id },
      },
    });
  });
}

export function attachElementCrop(rect: BoxRect, env: StageEnv): void {
  const pad = 12;
  const left = Math.max(0, Math.round(rect.left - pad));
  const top = Math.max(0, Math.round(rect.top - pad));
  const vp = readViewportSize();
  const width = Math.min(
    Math.max(48, Math.round(rect.width + pad * 2)),
    Math.max(48, vp.width - left),
  );
  const height = Math.min(
    Math.max(36, Math.round(rect.height + pad * 2)),
    Math.max(36, vp.height - top),
  );
  void captureRegionToDataUrl({ left, top, width, height })
    .then(async (dataUrl) => {
      if (!dataUrl?.startsWith("data:image/png;base64,")) return;
      const res = await env.transport.send({
        type: "upload_asset",
        kind: "image",
        mimeType: "image/png",
        dataBase64: dataUrl.slice("data:image/png;base64,".length),
        width,
        height,
      });
      if (isAttachment(res)) {
        env.dispatch({
          type: "popover_edit",
          edit: { kind: "add_attachment", attachment: res },
        });
      }
    })
    .catch(() => undefined);
}

async function uploadStageScene(
  stage: StageSurface,
  scene: ExcalidrawScene,
  env: StageEnv,
): Promise<Attachment | null> {
  const exported = await exportSceneToPngBase64(scene, env.theme);
  const payload = {
    type: "upload_asset" as const,
    kind: "drawing" as const,
    mimeType: "image/png" as const,
    dataBase64: exported.dataBase64,
    width: exported.width,
    height: exported.height,
    scene,
  };
  if (
    stage.origin.kind === "sheet" &&
    stage.origin.targetId !== env.artifactId
  ) {
    const base = resolveTargetApiBase(env.apiBase, stage.origin.targetId);
    const res = await fetch(`${base}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`Upload failed (${res.status})`);
    const parsed: unknown = await res.json();
    return isAttachment(parsed) ? parsed : null;
  }
  const res = await env.transport.send(payload);
  return isAttachment(res) ? res : null;
}

function formatAttachError(err: unknown, hasAltMode: boolean): string {
  const hint = hasAltMode
    ? "Try again or switch to Region mode."
    : "Check your connection and try again.";
  const detail = err instanceof Error ? err.message.trim() : "";
  return detail
    ? `Could not attach drawing: ${detail} ${hint}`
    : `Could not attach drawing. ${hint}`;
}

function deliverAttachment(
  origin: StageOrigin,
  attachment: Attachment,
  env: StageEnv,
): void {
  if (origin.kind === "send") {
    env.onSendAttached?.(attachment, origin.replaceAttachmentId);
  } else if (origin.kind === "host-modal") {
    const { attachments, spec, values } = origin.modal;
    spec.onDraftChange?.({
      values,
      attachments: upsertAttachment(
        attachments,
        attachment,
        origin.replaceAttachmentId,
      ).map((att) =>
        Object.assign({}, att, { url: attachmentUrl(att, env.apiBase) }),
      ),
    });
  }
  env.dispatch({ type: "stage_attached", origin, attachment });
}

export function attachStageAndUpload(
  stage: StageSurface,
  scene: ExcalidrawScene,
  env: StageEnv,
): void {
  if (getStageAttachStatus().kind === "attaching") return;
  const hasAltMode = Boolean(stage.scenes.region && stage.mode === "diagram");
  const fail = (err: unknown): void =>
    setStageAttachStatus({
      kind: "error",
      message: formatAttachError(err, hasAltMode),
    });
  setStageAttachStatus({ kind: "attaching" });
  void uploadStageScene(stage, scene, env)
    .then((attachment) => {
      if (!attachment) {
        fail(null);
        return;
      }
      setStageAttachStatus({ kind: "idle" });
      deliverAttachment(stage.origin, attachment, env);
    })
    .catch(fail);
}

// ── Stage interaction types & pure layout/key helpers ──

export type StageInteraction =
  | { kind: "idle" }
  | { kind: "drawing"; element: SceneElement }
  | {
      kind: "moving";
      id: string;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      beforeScene: ExcalidrawScene;
      changed: boolean;
    }
  | ({
      kind: "resizing";
      beforeScene: ExcalidrawScene;
      changed: boolean;
    } & ResizeOrigin)
  | { kind: "text"; x: number; y: number; value: string; renameId?: string };

export const IDLE_STAGE: StageInteraction = { kind: "idle" };

export function safeCanvasDimensions(scene: ExcalidrawScene) {
  const width =
    Number.isFinite(scene.canvasWidth) && scene.canvasWidth >= 1
      ? scene.canvasWidth
      : 520;
  const height =
    Number.isFinite(scene.canvasHeight) && scene.canvasHeight >= 1
      ? scene.canvasHeight
      : 320;
  const fitted = fitSizeToViewport({ width, height }, { x: 24, y: 190 });
  return {
    width,
    height,
    frameWidth: fitted.width,
    frameHeight: fitted.height,
  };
}

export function svgPoint(
  svg: SVGSVGElement | null,
  event: { readonly clientX: number; readonly clientY: number },
  canvas: { readonly width: number; readonly height: number },
): { x: number; y: number } {
  const rect = svg?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: Math.round(((event.clientX - rect.left) * canvas.width) / rect.width),
    y: Math.round(((event.clientY - rect.top) * canvas.height) / rect.height),
  };
}

export function formatStageTitle(
  stageMode: StageMode | undefined,
  title?: string,
): string {
  const name = title?.trim();
  if (stageMode === "diagram") return `Diagram · ${name || "Flowchart"}`;
  if (stageMode === "blank") return `Canvas · ${name || "Sketch"}`;
  return `Screenshot · ${name || "Selection"}`;
}

export function resolveHistoryKeyAction(
  event: KeyboardEvent<HTMLDivElement>,
): "undo" | "redo" | null {
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && key === "z") {
    return event.shiftKey ? "redo" : "undo";
  }
  return event.ctrlKey && !event.metaKey && !event.shiftKey && key === "y"
    ? "redo"
    : null;
}

export function resolveFrameScrimPadding(
  frameSelector: string | undefined,
  vp: {
    readonly left: number;
    readonly width: number;
    readonly narrow: boolean;
  },
  minFrameWidth: number,
): CSSProperties | undefined {
  if (!frameSelector || vp.narrow || typeof document === "undefined") {
    return undefined;
  }
  const rect = document.querySelector(frameSelector)?.getBoundingClientRect();
  if (!rect || rect.width < Math.min(minFrameWidth, vp.width * 0.55)) {
    return undefined;
  }
  const padL = Math.max(0, Math.round(rect.left - vp.left));
  const padR = Math.max(0, Math.round(vp.left + vp.width - rect.right));
  return padL < 16 && padR < 16
    ? undefined
    : { paddingLeft: `${padL}px`, paddingRight: `${padR}px` };
}
