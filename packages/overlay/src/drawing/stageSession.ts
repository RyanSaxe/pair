/**
 * Async drawing stage session helpers: region and element screenshot capture,
 * popover-anchored diagram/element/blank stage launch, editable scene
 * hydration from attachments, PNG upload, and stage dispatch.
 */
import type { Dispatch } from "react";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import type {
  Anchor,
  Attachment,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolvePopoverTarget } from "../store/reviewHelpers.ts";
import type { BoxRect } from "../hooks/useCommentMode.ts";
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
import { exportSceneToPngBase64 } from "./export.ts";
import { mermaidToScene } from "./mermaid.ts";
import {
  createBlankScene,
  getStageAttachStatus,
  isExcalidrawScene,
  setStageAttachStatus,
  validateSceneForExport,
  type ExcalidrawScene,
} from "./scene.ts";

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

export async function prepareRegionStage(
  info: { rect: BoxRect; mermaidSource?: string },
  theme: PageTheme,
): Promise<{ scene: ExcalidrawScene; altScene?: ExcalidrawScene }> {
  const vp = readViewportSize();
  const maxW = Math.max(240, vp.width - 32);
  const maxH = Math.max(180, vp.height - 132);
  const rawW = Math.max(1, Math.round(info.rect.width));
  const rawH = Math.max(1, Math.round(info.rect.height));
  const scale = Math.min(1, maxW / rawW, maxH / rawH);
  const bgW = Math.round(rawW * scale);
  const bgH = Math.round(rawH * scale);
  const width = Math.max(260, bgW);
  const height = Math.max(180, bgH);
  const backgroundColor = resolveRegionBackgroundColor(info.rect);
  const backgroundDataUrl = await captureRegionToDataUrl(info.rect);
  return {
    scene: createBlankScene({
      width,
      height,
      backgroundDataUrl,
      backgroundColor,
      backgroundRect: {
        x: Math.round((width - bgW) / 2),
        y: Math.round((height - bgH) / 2),
        w: bgW,
        h: bgH,
      },
    }),
    altScene: info.mermaidSource
      ? mermaidToScene(info.mermaidSource, theme)
      : undefined,
  };
}

export async function loadEditableDrawingScene(
  att: Attachment,
  apiBase: string,
): Promise<ExcalidrawScene> {
  if (isExcalidrawScene(att.scene)) return att.scene;
  const assetUrl = attachmentUrl(att, apiBase);
  const loaded = await loadImageUrlToDataUrl(assetUrl);
  const vp = readViewportSize();
  const maxW = Math.max(240, vp.width - 32);
  const maxH = Math.max(180, vp.height - 132);
  const rawW = loaded?.width ?? att.width ?? 480;
  const rawH = loaded?.height ?? att.height ?? 320;
  const ratio = Math.min(1, maxW / rawW, maxH / rawH);
  return createBlankScene({
    width: Math.max(240, Math.round(rawW * ratio)),
    height: Math.max(160, Math.round(rawH * ratio)),
    backgroundDataUrl: loaded?.dataUrl,
  });
}

async function buildDrawingUploadPayload(
  scene: ExcalidrawScene,
  theme: PageTheme,
): Promise<{
  type: "upload_asset";
  kind: "drawing";
  mimeType: "image/png";
  dataBase64: string;
  width: number;
  height: number;
  scene: ExcalidrawScene;
}> {
  const exported = await exportSceneToPngBase64(scene, theme);
  return {
    type: "upload_asset",
    kind: "drawing",
    mimeType: "image/png",
    dataBase64: exported.dataBase64,
    width: exported.width,
    height: exported.height,
    scene,
  };
}

export async function uploadDrawingScene(
  scene: ExcalidrawScene,
  theme: PageTheme,
  transport: OverlayTransport,
): Promise<Attachment | null> {
  const payload = await buildDrawingUploadPayload(scene, theme);
  const res = await transport.send(payload);
  return isAttachment(res) ? res : null;
}

async function uploadDrawingSceneToTarget(
  scene: ExcalidrawScene,
  theme: PageTheme,
  targetApiBase: string,
): Promise<Attachment | null> {
  const payload = await buildDrawingUploadPayload(scene, theme);
  const res = await fetch(`${targetApiBase}/assets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Upload failed (${res.status})`);
  }
  const parsed: unknown = await res.json();
  return isAttachment(parsed) ? parsed : null;
}

function resolveAnchorForPopover(
  popover: PopoverSurface,
  feedback: FeedbackState,
): Anchor | null {
  const target = resolvePopoverTarget(
    popover.selection,
    feedback.notes,
    feedback.threads,
  );
  if (!target) return null;
  if (target.kind === "new") return target.anchor;
  if (target.kind === "note") return target.note.anchor;
  return target.thread.anchor;
}

function findElementForAnchor(anchor: Anchor): HTMLElement | null {
  if (typeof document === "undefined" || anchor.kind === "page") return null;
  const selector =
    anchor.kind === "region" ? anchor.hostSelector : anchor.selector;
  try {
    const el = document.querySelector(selector);
    return el instanceof HTMLElement ? el : null;
  } catch {
    return null;
  }
}

function toVisibleBoxRect(el: HTMLElement): BoxRect | null {
  const rect = el.getBoundingClientRect();
  if (rect.width < 24 || rect.height < 24) return null;
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

export function launchRegionStage(
  info: { anchor: Anchor; rect: BoxRect; mermaidSource?: string },
  env: StageEnv,
): void {
  setStageAttachStatus({ kind: "idle" });
  env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
  void prepareRegionStage(info, env.theme).then((payload) => {
    const blankScene = createBlankScene({
      width: payload.scene.canvasWidth,
      height: payload.scene.canvasHeight,
    });
    const scenes: Partial<Record<StageMode, ExcalidrawScene>> = {
      region: payload.scene,
      ...(payload.altScene ? { diagram: payload.altScene } : {}),
      blank: blankScene,
    };
    env.dispatch({
      type: "set_surface",
      next: {
        kind: "stage",
        mode: "region",
        scene: payload.scene,
        scenes,
        origin: {
          kind: "region",
          anchor: info.anchor,
          rect: info.rect,
          mode: env.readOnlyNotes ? "ask" : readDefaultCommentMode(),
        },
      },
    });
  });
}

export type SheetStageOriginInput = Omit<
  Extract<StageOrigin, { kind: "sheet" }>,
  "kind"
>;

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

function findMermaidHost(
  el: HTMLElement,
): { host: HTMLElement; source: string } | null {
  const found =
    el.closest("[data-mermaid-source]") ??
    el.querySelector("[data-mermaid-source]");
  if (!(found instanceof HTMLElement)) return null;
  const source = found.getAttribute("data-mermaid-source")?.trim();
  return source ? { host: found, source } : null;
}

function resolvePopoverStageTarget(
  popover: PopoverSurface,
  feedback: FeedbackState,
): { rect: BoxRect; mermaidSource?: string } | null {
  const anchor = resolveAnchorForPopover(popover, feedback);
  const el = anchor ? findElementForAnchor(anchor) : null;
  if (!anchor || !el) return null;
  const mermaid = findMermaidHost(el);
  if (!mermaid && anchor.kind === "text") return null;
  const rect = toVisibleBoxRect(mermaid ? mermaid.host : el);
  return rect ? { rect, mermaidSource: mermaid?.source } : null;
}

function isDiagramScene(scene: ExcalidrawScene): boolean {
  if (scene.backgroundDataUrl) return false;
  return scene.elements.some(
    (el) =>
      el.id.startsWith("node-") ||
      el.id.startsWith("edge-") ||
      Boolean(el.fromId || el.toId),
  );
}

function classifyEditableSceneMode(scene: ExcalidrawScene): StageMode {
  if (isDiagramScene(scene)) return "diagram";
  if (scene.backgroundDataUrl) return "region";
  return "blank";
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

  setStageAttachStatus({ kind: "idle" });
  void prepareRegionStage(target, env.theme).then((payload) => {
    const initialMode: StageMode = payload.altScene ? "diagram" : "region";
    const initialScene = payload.altScene ?? payload.scene;
    const blankScene = createBlankScene({
      width: initialScene.canvasWidth,
      height: initialScene.canvasHeight,
    });
    const scenes: Partial<Record<StageMode, ExcalidrawScene>> = {
      ...(payload.altScene ? { diagram: payload.altScene } : {}),
      region: payload.scene,
      blank: blankScene,
    };
    env.dispatch({
      type: "set_surface",
      next: {
        kind: "stage",
        mode: initialMode,
        scene: initialScene,
        scenes,
        origin: { kind: "popover", popover },
      },
    });
  });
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
  void loadEditableDrawingScene(attachment, apiBase).then((scene) => {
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

function formatAttachError(err: unknown, hasAltMode: boolean): string {
  const hint = hasAltMode
    ? "Try again or switch to Region mode."
    : "Check your connection and try again.";
  if (err instanceof Error && err.message.trim().length > 0) {
    return `Could not attach drawing: ${err.message} ${hint}`;
  }
  return `Could not attach drawing. ${hint}`;
}

function uploadStageScene(
  stage: StageSurface,
  scene: ExcalidrawScene,
  env: StageEnv,
): Promise<Attachment | null> {
  if (
    stage.origin.kind === "sheet" &&
    stage.origin.targetId !== env.artifactId
  ) {
    return uploadDrawingSceneToTarget(
      scene,
      env.theme,
      resolveTargetApiBase(env.apiBase, stage.origin.targetId),
    );
  }
  return uploadDrawingScene(scene, env.theme, env.transport);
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
      const dataBase64 = dataUrl.slice("data:image/png;base64,".length);
      const res = await env.transport.send({
        type: "upload_asset",
        kind: "image",
        mimeType: "image/png",
        dataBase64,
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

export function attachStageAndUpload(
  stage: StageSurface,
  scene: ExcalidrawScene,
  env: StageEnv,
): void {
  if (getStageAttachStatus().kind === "attaching") return;
  const hasAltMode = Boolean(stage.scenes.region && stage.mode === "diagram");
  const invalid = validateSceneForExport(scene);
  if (invalid) {
    setStageAttachStatus({
      kind: "error",
      message: formatAttachError(new Error(invalid), hasAltMode),
    });
    return;
  }
  setStageAttachStatus({ kind: "attaching" });
  void uploadStageScene(stage, scene, env)
    .then((attachment) => {
      if (!attachment) {
        setStageAttachStatus({
          kind: "error",
          message: formatAttachError(null, hasAltMode),
        });
        return;
      }
      setStageAttachStatus({ kind: "idle" });
      if (stage.origin.kind === "send") {
        env.onSendAttached?.(attachment, stage.origin.replaceAttachmentId);
      } else if (stage.origin.kind === "host-modal") {
        const nextAttachments = upsertAttachment(
          stage.origin.modal.attachments,
          attachment,
          stage.origin.replaceAttachmentId,
        );
        stage.origin.modal.spec.onDraftChange?.({
          values: stage.origin.modal.values,
          attachments: nextAttachments.map((att) =>
            Object.assign({}, att, { url: attachmentUrl(att, env.apiBase) }),
          ),
        });
      }
      env.dispatch({
        type: "stage_attached",
        origin: stage.origin,
        attachment,
      });
    })
    .catch((err: unknown) => {
      setStageAttachStatus({
        kind: "error",
        message: formatAttachError(err, hasAltMode),
      });
    });
}
