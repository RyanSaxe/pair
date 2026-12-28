/**
 * Everything an open surface needs from the overlay root: config, the live
 * store snapshot, runtime commands, route-scoped data, and surface actions.
 */
import { createContext, useContext, type RefObject } from "react";
import type {
  Note,
  OverlayConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { DockSlot, SafeInsets } from "./dock/dockGeometry.ts";
import type { DockActionsController } from "./hostBridge.ts";
import type {
  RouteConfigState,
  SendUploads,
} from "./hooks/useOverlayEffects.ts";
import type { OverlayActions } from "./overlayActions.ts";
import type { SurfaceTransitionStore } from "./state/surfaceStack.ts";
import type { OverlayCommands } from "./store/commands.ts";
import type { OverlayState, OverlayStore } from "./store/overlayStore.ts";
import type { OverlaySyncRuntime } from "./store/syncEffects.ts";
import type { OverlayTransport } from "./transport.ts";
import type { NotificationsController } from "./workbench/hubDataClient.ts";
import type { WorkbenchStore } from "./workbench/workbenchStore.ts";

export interface OverlayContextValue {
  readonly config: OverlayConfig;
  readonly hubBase: string;
  readonly hostElement: HTMLElement;
  readonly transport: OverlayTransport;
  readonly store: OverlayStore;
  readonly surfaceTransitionStore: SurfaceTransitionStore;
  readonly state: OverlayState;
  readonly runtime: OverlaySyncRuntime;
  readonly commands: OverlayCommands;
  readonly actions: OverlayActions;
  readonly workbenchStore: WorkbenchStore;
  readonly route: RouteConfigState;
  readonly currentRoute: string;
  readonly routeComments: {
    readonly notes: Note[];
    readonly threads: Thread[];
  };
  readonly notifications: NotificationsController;
  readonly bellUnreadCount: number;
  readonly bellHasWarning: boolean;
  readonly sendUploads: SendUploads;
  readonly dockActions: DockActionsController;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly dockSafe: SafeInsets;
  readonly handoffText: string;
  readonly sendSubmitRef: RefObject<(() => void) | null>;
  readonly sheetEscapeRef: RefObject<(() => boolean) | null>;
}

export const OverlayContext = createContext<OverlayContextValue | null>(null);

export function useOverlayContext(): OverlayContextValue {
  const value = useContext(OverlayContext);
  if (!value) {
    throw new Error("OverlayContext is missing above this component.");
  }
  return value;
}
