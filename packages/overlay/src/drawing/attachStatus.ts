/**
 * Whether the open drawing is being attached, shared by the stage and the
 * upload that outlives its event handler.
 */
import { useSyncExternalStore } from "react";
import { createListenerSet } from "../state/reducerStore.ts";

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
