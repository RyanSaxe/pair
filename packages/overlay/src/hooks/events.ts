/** Window and document event helpers shared by the lifecycle hooks. */
import { useEffect, useEffectEvent } from "react";
import { toRecord } from "../lib/decode.ts";

export const readEventDetail = (event: Event): Record<string, unknown> | null =>
  event instanceof CustomEvent ? toRecord(event.detail) : null;

/** Subscribes to window events for the caller's lifetime. */
export function useWindowEvents(
  types: readonly string[],
  handler: (event: Event) => void,
): void {
  const latest = useEffectEvent(handler);
  const typesKey = types.join(" ");
  useEffect(() => {
    const listener = (event: Event): void => latest(event);
    const names = typesKey.split(" ");
    for (const name of names) window.addEventListener(name, listener);
    return (): void => {
      for (const name of names) window.removeEventListener(name, listener);
    };
  }, [typesKey]);
}
