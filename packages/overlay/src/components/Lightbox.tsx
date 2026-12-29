/**
 * Full-screen image and drawing preview with click-to-zoom (fit vs zoomed) and
 * a direct edit/annotate action for attachments that can be redrawn.
 */
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";
import { Pencil, X, ZoomIn, ZoomOut } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { isExcalidrawScene } from "../drawing/scene.ts";
import { launchEditStage } from "../drawing/stageSession.ts";
import { useWindowEvents } from "../hooks/useDomPrimitives.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import type {
  LightboxReturn,
  OverlaySurface as SurfaceState,
  StageOrigin,
} from "../store/overlayStore.ts";
import { attachmentUrl, resolveTargetApiBase } from "../transport.ts";
import { useSurfaceMode } from "../viewport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";

type LightboxSurface = Extract<SurfaceState, { kind: "lightbox" }>;

const ZOOM_IN_KEYS = new Set(["+", "="]);
const ZOOM_OUT_KEYS = new Set(["-", "0"]);

interface ZoomState {
  readonly width: number;
  readonly label: string;
}

function useLightboxZoom(imgRef: RefObject<HTMLImageElement | null>): {
  readonly zoomed: boolean;
  readonly label: string;
  readonly style: CSSProperties | undefined;
  readonly toggle: () => void;
} {
  const [zoomState, setZoomState] = useState<ZoomState | null>(null);
  const zoomed = zoomState !== null;
  const setZoomed = (next: boolean): void => {
    if (next === zoomed) return;
    const img = next ? imgRef.current : null;
    if (!img) {
      setZoomState(null);
      return;
    }
    const { width } = img.getBoundingClientRect();
    const useNatural = img.naturalWidth > width * 1.15;
    const nextWidth = Math.max(
      320,
      useNatural ? img.naturalWidth : Math.round(width * 1.8),
    );
    const label = useNatural
      ? "100%"
      : `${Math.round((nextWidth / Math.max(1, width)) * 100)}%`;
    setZoomState({ width: nextWidth, label });
  };
  useWindowEvents(["keydown"], (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    const zoomIn = ZOOM_IN_KEYS.has(event.key);
    if (!zoomIn && !ZOOM_OUT_KEYS.has(event.key)) return;
    event.preventDefault();
    setZoomed(zoomIn);
  });
  return {
    zoomed,
    label: zoomState?.label ?? "Fit",
    style: zoomState
      ? { width: `${zoomState.width}px`, maxWidth: "none", maxHeight: "none" }
      : undefined,
    toggle: () => setZoomed(!zoomed),
  };
}

/** The lightbox is a full-bleed QuickLook frame, without the surface card shadow. */
const BARE_FRAME = { boxShadow: "none", overflow: "hidden" } as const;

/** Where an edited attachment goes back to, when the opener allows editing. */
function resolveEditOrigin(
  returnTo: LightboxReturn,
): Exclude<StageOrigin, { kind: "region" }> | null {
  if (returnTo.kind === "idle" || !returnTo.editable) return null;
  if (returnTo.kind === "popover") {
    return { kind: "popover", popover: returnTo.popover };
  }
  if (returnTo.kind === "host-modal") {
    return { kind: "host-modal", modal: returnTo.modal };
  }
  const { pendingReplyDraft: draft, initialThreadId, targetId } = returnTo;
  if (!draft || !initialThreadId || !targetId) return null;
  return {
    kind: "sheet",
    initialTab: returnTo.initialTab,
    threadKey: draft.threadKey,
    threadId: initialThreadId,
    targetId,
    draftText: draft.text,
    attachments: draft.attachments,
  };
}

function resolvePageImage(image: LightboxSurface["image"]) {
  if (!image) {
    return {
      src: "",
      alt: "Screenshot preview",
      title: "Preview",
      isDrawing: false,
    };
  }
  const caption = image.caption ? image.caption.trim() : "";
  const alt = image.alt ? image.alt.trim() : "";
  return {
    src: image.src,
    alt: alt || "Screenshot preview",
    title: caption || alt || "Preview",
    isDrawing: false,
  };
}

function resolveMedia(surface: LightboxSurface, configApiBase: string) {
  const { attachment, image, returnTo } = surface;
  if (!attachment) return resolvePageImage(image);
  const apiBase =
    returnTo.kind === "sheet" && returnTo.targetId
      ? resolveTargetApiBase(configApiBase, returnTo.targetId)
      : configApiBase;
  const isDrawing =
    attachment.kind === "drawing" && isExcalidrawScene(attachment.scene);
  return {
    src: attachmentUrl(attachment, apiBase),
    alt: isDrawing ? "Drawing" : "Screenshot preview",
    title: isDrawing ? "Drawing" : "Screenshot",
    isDrawing,
  };
}

function HeaderAction(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly iconOnly: boolean;
  readonly pressed?: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={props.iconOnly ? "lightbox-icon-btn" : "lightbox-action-btn"}
      aria-label={props.iconOnly ? props.label : undefined}
      aria-pressed={props.pressed}
      onClick={props.onClick}
    >
      <span className="lightbox-btn-ic" aria-hidden="true">
        {props.icon}
      </span>
      {!props.iconOnly && <span>{props.label}</span>}
    </button>
  );
}

function EditHeaderAction(props: {
  readonly attachment?: Attachment;
  readonly returnTo: LightboxReturn;
  readonly isDrawing: boolean;
  readonly iconOnly: boolean;
}): ReactElement | null {
  const { actions } = useOverlayContext();
  const { attachment } = props;
  const origin = resolveEditOrigin(props.returnTo);
  if (!attachment || !origin) return null;
  return (
    <HeaderAction
      icon={<Pencil size={props.iconOnly ? 16 : 14} />}
      label={props.isDrawing ? "Edit drawing" : "Annotate"}
      iconOnly={props.iconOnly}
      onClick={() => launchEditStage(attachment, origin, actions.stageEnv())}
    />
  );
}

function LightboxHeader(props: {
  readonly surface: LightboxSurface;
  readonly title: string;
  readonly isDrawing: boolean;
  readonly isSheet: boolean;
  readonly zoomed: boolean;
  readonly zoomLabel: string;
  readonly onToggleZoom: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const { isSheet, zoomed } = props;
  const zoomIconSize = isSheet ? 16 : 14;
  return (
    <header className="lightbox-hd">
      <div className="lightbox-hd-left" aria-hidden="true" />
      <div className="lightbox-hd-center">
        <span className="lightbox-title ov-truncate">{props.title}</span>
        {!isSheet && (
          <span className="lightbox-sep-dot" aria-hidden="true">
            ·
          </span>
        )}
        <span
          className="lightbox-zoom-state ov-num"
          data-zoomed={zoomed ? "true" : undefined}
        >
          {props.zoomLabel}
        </span>
      </div>
      <div className="lightbox-hd-right">
        <EditHeaderAction
          attachment={props.surface.attachment}
          returnTo={props.surface.returnTo}
          isDrawing={props.isDrawing}
          iconOnly={isSheet}
        />
        <HeaderAction
          icon={
            zoomed ? (
              <ZoomOut size={zoomIconSize} />
            ) : (
              <ZoomIn size={zoomIconSize} />
            )
          }
          label={zoomed ? "Fit" : "Zoom"}
          iconOnly={isSheet}
          pressed={zoomed}
          onClick={props.onToggleZoom}
        />
        <span className="lightbox-hd-div" aria-hidden="true" />
        <button
          type="button"
          className="lightbox-icon-btn lightbox-close-btn"
          aria-label="Close"
          onClick={props.onClose}
        >
          <X size={isSheet ? 18 : 16} />
        </button>
      </div>
    </header>
  );
}

export function Lightbox(props: {
  readonly surface: LightboxSurface;
}): ReactElement | null {
  const { surface } = props;
  const { config, store } = useOverlayContext();
  const isSheet = useSurfaceMode() === "sheet";
  const imgRef = useRef<HTMLImageElement | null>(null);
  const backdropDownRef = useRef(false);
  const zoom = useLightboxZoom(imgRef);
  const media = resolveMedia(surface, config.apiBase);
  if (!media.src) return null;
  const zoomCls = zoom.zoomed ? "is-zoomed" : "";
  const onClose = (): void => store.dispatch({ type: "close_lightbox" });
  const onViewportPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    backdropDownRef.current = event.target === event.currentTarget;
  };
  const onViewportClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const valid =
      backdropDownRef.current && event.target === event.currentTarget;
    backdropDownRef.current = false;
    if (valid) onClose();
  };

  return (
    <OverlaySurface
      className={`lightbox-box ${zoomCls}`.trim()}
      stageClassName="lightbox-scrim"
      placement="center"
      scrim="stage-class"
      ariaModal
      ariaLabel={media.isDrawing ? "Drawing preview" : "Image preview"}
      floatingStyle={BARE_FRAME}
      sheetStyle={BARE_FRAME}
      modalFocus={{
        focusContainer: true,
        restoreSelector:
          '.popover .att-open, .sheet .att-open, [data-act="send"]',
      }}
      onDismiss={onClose}
    >
      <LightboxHeader
        surface={surface}
        title={media.title}
        isDrawing={media.isDrawing}
        isSheet={isSheet}
        zoomed={zoom.zoomed}
        zoomLabel={zoom.label}
        onToggleZoom={zoom.toggle}
        onClose={onClose}
      />
      <div
        role="presentation"
        className="lightbox-viewport"
        onPointerDown={onViewportPointerDown}
        onClick={onViewportClick}
      >
        <button
          type="button"
          className={`lightbox-img-btn ${zoomCls}`.trim()}
          onClick={zoom.toggle}
          aria-label={
            zoom.zoomed ? "Fit image to screen" : "Zoom image to full size"
          }
        >
          <img
            ref={imgRef}
            src={media.src}
            alt={media.alt}
            style={zoom.style}
            className={zoomCls || undefined}
          />
        </button>
      </div>
    </OverlaySurface>
  );
}
