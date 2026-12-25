/**
 * Single shared, ref-counted host-document MutationObserver bus.
 *
 * Replaces scattered document/body MutationObservers with one root observer
 * using `attributeOldValue: true` so no-op attribute writes and overlay-owned
 * Shadow DOM / safe-area probe nodes never wake subscribers.
 */
import { OVERLAY_HOST_ID } from "./dom.ts";

interface HostMutationFilter {
  readonly scope?: "document" | "root" | "body";
  readonly types?: ReadonlyArray<MutationRecord["type"]>;
  readonly attributes?: readonly string[];
  readonly directTargetOnly?: boolean;
}

interface Subscription {
  readonly listener: (records: readonly MutationRecord[]) => void;
  readonly scope: "document" | "root" | "body";
  readonly types: ReadonlySet<MutationRecord["type"]> | null;
  readonly attributes: ReadonlySet<string> | null;
  readonly directTargetOnly: boolean;
}

const subscriptions = new Set<Subscription>();
let sharedObserver: MutationObserver | null = null;

function isOverlayOrProbeNode(node: Node, host: Element | null): boolean {
  if (host && (node === host || host.contains(node))) return true;
  return node instanceof Element && node.hasAttribute("data-pair-safe-probe");
}

/** False for no-op writes and for changes the overlay made itself. */
export function isExternalRecord(
  rec: MutationRecord,
  host: Element | null,
): boolean {
  const { target } = rec;
  if (isOverlayOrProbeNode(target, host)) return false;
  if (rec.type === "childList") {
    return [...rec.addedNodes, ...rec.removedNodes].some(
      (node) => !isOverlayOrProbeNode(node, host),
    );
  }
  if (rec.type === "characterData") return target.textContent !== rec.oldValue;
  const attr = rec.attributeName;
  return (
    attr !== null &&
    (!(target instanceof Element) || target.getAttribute(attr) !== rec.oldValue)
  );
}

function matchesScope(rec: MutationRecord, sub: Subscription): boolean {
  if (sub.scope === "root") return rec.target === document.documentElement;
  if (sub.scope === "document") return true;
  return sub.directTargetOnly
    ? rec.target === document.body
    : document.body?.contains(rec.target);
}

function matchesSubscription(rec: MutationRecord, sub: Subscription): boolean {
  if (sub.types && !sub.types.has(rec.type)) return false;
  if (
    rec.type === "attributes" &&
    sub.attributes &&
    (!rec.attributeName || !sub.attributes.has(rec.attributeName))
  ) {
    return false;
  }
  return matchesScope(rec, sub);
}

function dispatchHostMutations(records: MutationRecord[]): void {
  if (subscriptions.size === 0) return;
  const host = document.getElementById(OVERLAY_HOST_ID);
  const external = records.filter((rec) => isExternalRecord(rec, host));
  if (external.length === 0) return;
  for (const sub of Array.from(subscriptions)) {
    const matched = external.filter((rec) => matchesSubscription(rec, sub));
    if (matched.length > 0) sub.listener(matched);
  }
}

function ensureObserverAttached(): void {
  if (
    sharedObserver !== null ||
    typeof MutationObserver === "undefined" ||
    typeof document === "undefined" ||
    !document.documentElement
  ) {
    return;
  }
  sharedObserver = new MutationObserver(dispatchHostMutations);
  sharedObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });
}

function detachObserverIfUnused(): void {
  if (subscriptions.size > 0 || sharedObserver === null) return;
  sharedObserver.disconnect();
  sharedObserver = null;
}

export function subscribeHostMutations(
  listener: (records: readonly MutationRecord[]) => void,
  filter?: HostMutationFilter,
): () => void {
  const sub: Subscription = {
    listener,
    scope: filter?.scope ?? "document",
    types: filter?.types ? new Set(filter.types) : null,
    attributes: filter?.attributes ? new Set(filter.attributes) : null,
    directTargetOnly: filter?.directTargetOnly ?? false,
  };
  subscriptions.add(sub);
  ensureObserverAttached();
  return (): void => {
    subscriptions.delete(sub);
    detachObserverIfUnused();
  };
}

export function subscribeDocumentAttributes(
  attributes: readonly string[],
  listener: () => void,
): () => void {
  return subscribeHostMutations(() => listener(), {
    scope: "root",
    types: ["attributes"],
    attributes,
  });
}
