/**
 * Keeps a surface mounted while it transitions closed. The surface that was
 * just replaced or dismissed stays beside the current one as a closing layer
 * until its own exit transition reports back, so closing a surface and
 * switching between two surfaces both animate.
 *
 * A closing layer is the surface's last render, frozen. The state it was
 * rendered from has already moved on (its draft is gone, the dock it anchors
 * to may be hidden), so rendering it again would resize or move it mid-exit.
 */
import {
  createContext,
  createElement,
  Fragment,
  useCallback,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { OverlaySurface as OverlaySurfaceState } from "../state/surface.ts";

export interface SurfacePresence {
  readonly closing: boolean;
  readonly onExited: () => void;
}

const OPEN_PRESENCE: SurfacePresence = {
  closing: false,
  onExited: () => {},
};

export const SurfacePresenceContext =
  createContext<SurfacePresence>(OPEN_PRESENCE);

type SurfaceKind = OverlaySurfaceState["kind"];

const EXIT_ANIMATED_SURFACES = new Set<SurfaceKind>([
  "sheet",
  "send",
  "outline",
  "comments",
  "settings",
  "host-modal",
  "popover",
]);

function nextExitingKind(
  exiting: SurfaceKind | null,
  prev: SurfaceKind,
  kind: SurfaceKind,
): SurfaceKind | null {
  if (prev !== kind && EXIT_ANIMATED_SURFACES.has(prev)) return prev;
  return exiting === kind ? null : exiting;
}

function useExitingKind(kind: SurfaceKind): {
  readonly exiting: SurfaceKind | null;
  readonly closingPresence: SurfacePresence;
} {
  const [prevKind, setPrevKind] = useState(kind);
  const [exiting, setExiting] = useState<SurfaceKind | null>(null);

  if (prevKind !== kind) {
    setPrevKind(kind);
    const next = nextExitingKind(exiting, prevKind, kind);
    if (next !== exiting) setExiting(next);
  }

  const onExited = useCallback((): void => setExiting(null), []);
  const closingPresence = useMemo(
    (): SurfacePresence => ({ closing: true, onExited }),
    [onExited],
  );
  return { exiting: exiting === kind ? null : exiting, closingPresence };
}

/** Renders one layer, holding on to its last open render while it closes. */
function SurfaceLayerSlot(props: {
  readonly presence: SurfacePresence;
  readonly children?: ReactNode;
}): ReactElement {
  const { presence, children } = props;
  const [lastOpen, setLastOpen] = useState(children);
  if (!presence.closing && lastOpen !== children) setLastOpen(children);
  return createElement(
    SurfacePresenceContext.Provider,
    { value: presence },
    presence.closing ? lastOpen : children,
  );
}

/**
 * Renders the current surface, plus the previous one while it closes. Layers
 * are keyed by surface kind, so the surface that was current keeps its
 * instance when it becomes the closing layer.
 */
export function SurfaceLayers(props: {
  readonly kind: SurfaceKind;
  readonly children: ReactNode;
}): ReactElement {
  const { exiting, closingPresence } = useExitingKind(props.kind);
  return createElement(
    Fragment,
    null,
    exiting !== null &&
      createElement(SurfaceLayerSlot, {
        key: exiting,
        presence: closingPresence,
      }),
    createElement(
      SurfaceLayerSlot,
      { key: props.kind, presence: OPEN_PRESENCE },
      props.children,
    ),
  );
}
