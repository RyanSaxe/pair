/**
 * Single shared, ref-counted host-document MutationObserver bus.
 *
 * Replaces scattered document/body MutationObservers with one root observer
 * using `attributeOldValue: true` so no-op attribute writes and overlay-owned
 * Shadow DOM / safe-area probe nodes never wake subscribers.
 */
import { OVERLAY_HOST_ID } from "./dom.ts";

export interface HostMutationFilter {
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

export function isOverlayOrProbeNode(
  node: Node,
  host: Element | null,
): boolean {
  if (host && (node === host || host.contains(node))) return true;
  return node instanceof Element && node.hasAttribute("data-pair-safe-probe");
}

function hasExternalChildChange(
  rec: MutationRecord,
  host: Element | null,
): boolean {
  for (const node of rec.addedNodes) {
    if (!isOverlayOrProbeNode(node, host)) return true;
  }
  for (const node of rec.removedNodes) {
    if (!isOverlayOrProbeNode(node, host)) return true;
  }
  return false;
}

function isExternalRecord(rec: MutationRecord, host: Element | null): boolean {
  if (isOverlayOrProbeNode(rec.target, host)) return false;
  if (rec.type === "attributes") {
    const attr = rec.attributeName;
    return (
      Boolean(attr) &&
      (!(rec.target instanceof Element) ||
        rec.target.getAttribute(attr ?? "") !== rec.oldValue)
    );
  }
  if (rec.type === "characterData") {
    return rec.target.textContent !== rec.oldValue;
  }
  return rec.type === "childList" ? hasExternalChildChange(rec, host) : true;
}

function matchesScope(rec: MutationRecord, sub: Subscription): boolean {
  if (sub.scope === "root") return rec.target === document.documentElement;
  if (sub.scope === "body") {
    const body = document.body;
    if (!body) return false;
    return sub.directTargetOnly
      ? rec.target === body
      : rec.target === body || body.contains(rec.target);
  }
  return true;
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
