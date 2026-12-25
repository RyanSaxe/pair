/** Inside a Compare pane: reports page scroll and follows the other pane. */
import { createSingleTimer } from "./hooks/scheduling.ts";
import { readFiniteNumber, toRecord } from "./lib/decode.ts";
import { readLayoutViewportSize } from "./viewport.ts";

function maxDocumentScrollY(): number {
  return Math.max(
    0,
    document.documentElement.scrollHeight - readLayoutViewportSize().height,
  );
}

export function installCompareScrollSyncBridge(): void {
  let applyingRemote = false;
  const settleTimer = createSingleTimer();
  window.addEventListener(
    "scroll",
    () => {
      if (applyingRemote) return;
      const max = maxDocumentScrollY();
      try {
        window.parent.postMessage(
          {
            type: "pair-compare-scroll",
            ratio: max > 0 ? window.scrollY / max : 0,
          },
          "*",
        );
      } catch {
        // Ignore detached parent
      }
    },
    { passive: true },
  );
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const rec = toRecord(event.data);
    if (rec?.type !== "pair-compare-scroll-to") return;
    const ratio = readFiniteNumber(rec.ratio);
    if (ratio === null) return;
    const targetY = Math.round(
      Math.min(1, Math.max(0, ratio)) * maxDocumentScrollY(),
    );
    if (Math.abs(window.scrollY - targetY) <= 1) return;
    applyingRemote = true;
    window.scrollTo(window.scrollX, targetY);
    settleTimer.start(() => {
      applyingRemote = false;
    }, 60);
  });
}
