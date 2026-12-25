/**
 * Document-anchored Note / Ask / Thread popover: locked desktop placement,
 * mobile top sheet, drag and resize, and per-line highlights of a new target.
 */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { edgeOfSlot, type DockSlot } from "../dock/dockGeometry.ts";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import {
  captureExternalFocus,
  usePopoverLifecycle,
} from "../hooks/useAnnotationLifecycle.ts";
import { useLayoutTick } from "../hooks/usePinLifecycle.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  isTargetAnchorHidden,
  resolveTargetLineRects,
} from "../popoverAnchor.ts";
import {
  resolveLockedPopoverLayout,
  type LockedDesktopLayout,
} from "../popoverLayout.ts";
import type { PopoverSurface } from "../store/overlayStore.ts";
import { toDataFlag } from "../store/presentation.ts";
import type { PopoverTarget } from "../store/reviewHelpers.ts";
import { useSurfaceMode } from "../viewport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { usePopoverModel, type PopoverModel } from "./popoverModel.ts";
import {
  HiddenAnchorStrip,
  PopoverBody,
  PopoverHeader,
} from "./PopoverParts.tsx";

function resolveSheetClear(
  dockSlot: DockSlot,
  dockFolded: boolean,
): { topClear: number; bottomClear: number } {
  const side = edgeOfSlot(dockSlot);
  if (side === "top") return { topClear: 58, bottomClear: 0 };
  if (side !== "bottom") return { topClear: 0, bottomClear: 0 };
  return { topClear: 0, bottomClear: dockFolded ? 56 : 64 };
}

function NewTargetBoxes({ p }: { p: PopoverModel }): ReactElement | null {
  const { target } = p;
  if (target.kind !== "new") return null;
  return (
    <>
      {resolveTargetLineRects(target, p.currentRoute, p.artifactId).map(
        (rect) => (
          <div
            key={`${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}`}
            className="target-box"
            data-kind={target.anchor.kind}
            data-mode={target.mode}
            style={{
              left: `${rect.left + window.scrollX}px`,
              top: `${rect.top + window.scrollY}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
            }}
          />
        ),
      )}
    </>
  );
}

interface PopoverProps {
  readonly surface: PopoverSurface;
  readonly target: PopoverTarget;
  readonly idKey: string;
}

/** Drag, resize, and a desktop position that stays put until it must move. */
function usePopoverPlacement(props: PopoverProps, p: PopoverModel) {
  const { target, idKey } = props;
  const { dockSlot, dockFolded, dockSafe } = useOverlayContext();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const { topClear, bottomClear } = resolveSheetClear(dockSlot, dockFolded);
  const interaction = useSurfaceInteraction({
    key: p.thread ? "thread" : "popover",
    surfaceRef: dialogRef,
    resetKey: idKey,
    bottomPad: bottomClear + dockSafe.bottom + 12,
    onCollapse: p.close,
  });
  const layoutInput = {
    target,
    idKey,
    wide: p.wide,
    dockSlot,
    dockFolded,
    dockSafe,
    currentRoute: p.currentRoute,
    artifactId: p.artifactId,
    size: interaction.size,
  };
  const [lockedLayout, setLockedLayout] = useState<LockedDesktopLayout | null>(
    () => resolveLockedPopoverLayout(layoutInput, null).nextLocked,
  );
  const { style, nextLocked } = resolveLockedPopoverLayout(
    layoutInput,
    lockedLayout,
  );
  if (nextLocked !== lockedLayout) setLockedLayout(nextLocked);
  return { dialogRef, interaction, style, topClear, bottomClear };
}

const SHEET_FOCUS = {
  autoFocus: false,
  focusContainer: false,
  lockScroll: true,
} as const;

export function Popover(props: PopoverProps): ReactElement {
  useLayoutTick();
  const { target } = props;
  const p = usePopoverModel(props.surface, target);
  const { mode, anchor } = p.meta;
  const { dialogRef, interaction, style, topClear, bottomClear } =
    usePopoverPlacement(props, p);
  const [prevExternalFocus] = useState(captureExternalFocus);
  const surfaceMode = useSurfaceMode();
  const anchorHidden = isTargetAnchorHidden(
    target,
    p.currentRoute,
    p.artifactId,
  );
  usePopoverLifecycle({
    dialogRef,
    suppressComposerFocus: props.surface.autoFocusComposer === false,
    prevExternalFocus,
    anchorHidden,
    anchor,
  });

  const isDocAnchored = style.position === "absolute";
  const hasUserHeight =
    interaction.size?.height !== undefined || interaction.hasExplicitHeight;
  return (
    <>
      {!anchorHidden && <NewTargetBoxes p={p} />}
      <OverlaySurface
        dialogRef={dialogRef}
        className="popover"
        stageZIndex="var(--z-popover, 2147483020)"
        placement={isDocAnchored ? "doc" : "sheet-top"}
        scrim="none"
        stageTopClear={topClear}
        stageBottomClear={bottomClear}
        floatingStyle={style}
        ariaLabel={mode === "ask" ? "Ask popover" : "Note popover"}
        dialogAttrs={{
          "data-mode": mode,
          "data-has-thread": toDataFlag(p.thread !== null),
          "data-wide": toDataFlag(p.wide),
          "data-anchored": isDocAnchored ? "doc" : undefined,
        }}
        interaction={interaction}
        modalFocus={surfaceMode === "sheet" ? SHEET_FOCUS : false}
      >
        <PopoverHeader p={p} />
        {anchorHidden && <HiddenAnchorStrip p={p} />}
        <PopoverBody p={p} fillComposer={!p.thread && hasUserHeight} />
      </OverlaySurface>
    </>
  );
}
