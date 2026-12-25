/**
 * Full-screen image and drawing preview with click-to-zoom (fit vs zoomed) and
 * a direct edit/annotate action for attachments that can be redrawn.
 */
import type { ReactElement, ReactNode } from "react";
import { useRef } from "react";
import { Pencil, X, ZoomIn, ZoomOut } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { isExcalidrawScene } from "../drawing/scene.ts";
import { launchEditStage } from "../drawing/stageSession.ts";
import { useLightboxZoom } from "../hooks/useSurfaceLifecycle.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import type {
  LightboxReturn,
  OverlaySurface as SurfaceState,
  StageOrigin,
} from "../store/overlayStore.ts";
import { attachmentUrl, resolveTargetApiBase } from "../transport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";

type LightboxSurface = Extract<SurfaceState, { kind: "lightbox" }>;

/** The lightbox is a bare frame around the image, without the surface card. */
const BARE_FRAME = { boxShadow: "none", overflow: "visible" } as const;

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

function resolveMedia(surface: LightboxSurface, configApiBase: string) {
  const { attachment, image, returnTo } = surface;
  if (!attachment) {
    return {
      src: image?.src ?? "",
      alt: image?.alt ?? "Screenshot preview",
      isDrawing: false,
    };
  }
  const apiBase =
    returnTo.kind === "sheet" && returnTo.targetId
      ? resolveTargetApiBase(configApiBase, returnTo.targetId)
      : configApiBase;
  const isDrawing =
    attachment.kind === "drawing" && isExcalidrawScene(attachment.scene);
  return {
    src: attachmentUrl(attachment, apiBase),
    alt: isDrawing ? "Drawing" : "Screenshot preview",
    isDrawing,
  };
}

function BarButton(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="pill sm"
      aria-pressed={props.pressed}
      onClick={props.onClick}
    >
      <span className="ic">{props.icon}</span>
      <span className="lb">{props.label}</span>
    </button>
  );
}

function EditButton(props: {
  readonly attachment?: Attachment;
  readonly returnTo: LightboxReturn;
  readonly isDrawing: boolean;
}): ReactElement | null {
  const { actions } = useOverlayContext();
  const { attachment } = props;
  const origin = resolveEditOrigin(props.returnTo);
  if (!attachment || !origin) return null;
  return (
    <BarButton
      icon={<Pencil size={14} />}
      label={props.isDrawing ? "Edit drawing" : "Annotate"}
      onClick={() => launchEditStage(attachment, origin, actions.stageEnv())}
    />
  );
}

export function Lightbox(props: {
  readonly surface: LightboxSurface;
}): ReactElement | null {
  const { surface } = props;
  const { config, store } = useOverlayContext();
  const imgRef = useRef<HTMLImageElement | null>(null);
  const zoom = useLightboxZoom(imgRef);
  const media = resolveMedia(surface, config.apiBase);
  if (!media.src) return null;
  const zoomCls = zoom.zoomed ? "is-zoomed" : "";
  const onClose = (): void => store.dispatch({ type: "close_lightbox" });

  return (
    <OverlaySurface
      className={`lightbox-box ov-row ${zoomCls}`.trim()}
      stageClassName="lightbox-scrim"
      placement="center"
      scrim="stage-class"
      ariaModal
      ariaLabel={media.isDrawing ? "Drawing preview" : "Image preview"}
      floatingStyle={BARE_FRAME}
      sheetStyle={BARE_FRAME}
      modalFocus={{
        restoreSelector:
          '.popover .att-open, .sheet .att-open, [data-act="send"]',
      }}
      onDismiss={onClose}
    >
      <div className="lightbox-viewport">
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
      {surface.image?.caption && (
        <div className="lightbox-caption ov-fg">{surface.image.caption}</div>
      )}
      <div className="stage-bar ov-row ov-gap-2 ink">
        <BarButton
          icon={zoom.zoomed ? <ZoomOut size={14} /> : <ZoomIn size={14} />}
          label={zoom.zoomed ? "Fit" : "Zoom"}
          pressed={zoom.zoomed}
          onClick={zoom.toggle}
        />
        <EditButton
          attachment={surface.attachment}
          returnTo={surface.returnTo}
          isDrawing={media.isDrawing}
        />
        <BarButton icon={<X size={14} />} label="Close" onClick={onClose} />
      </div>
    </OverlaySurface>
  );
}
