/**
 * Unified Top-Edge Console: floating .ink sibling of the Pair dock.
 * Renders live agent runs (with unified single-click run rows and aligned step
 * timelines), attached hairline shelves (thread reply jump, past round/revision
 * read-only notice, stacked alerts), offline copy fallback, delete undo drain,
 * and floating micro-pill minimization with zero host layout shift.
 */
import type { ReactElement } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ChevronDown, Minus } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import type { CalmRunSummary } from "../state/calmStatus.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import {
  readActiveStatusSlot,
  readOverlayPrefs,
  subscribeOverlayPrefs,
  type ActivityBarMode,
} from "../state/overlayPrefs.ts";
import type { StatusSlot } from "../state/dockSlots.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import { useRetainedExit } from "./OverlaySurface.tsx";
import {
  CopyChip,
  hasInlineChips,
  RunRow,
  runThreadId,
  StatusActionButtons,
  StatusPips,
} from "./TopEdgeConsoleParts.tsx";

export interface TopEdgeConsoleProps {
  readonly status: StatusPillModel | null;
  readonly hidden?: boolean;
  readonly openThreadId?: string | null;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

function OfflineDrawerBody(props: {
  readonly copyText?: string;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  return (
    <div className="tec-offline-body">
      <p className="tec-drawer-empty">
        Copy your notes to hand off to an agent.
      </p>
      {props.copyText && (
        <div className="tec-drawer-ft">
          <CopyChip
            text={props.copyText}
            label="Copy for agent"
            tone="danger"
            primary
            onFallback={props.onCopyFallback}
          />
        </div>
      )}
    </div>
  );
}

function PrimaryRunsBody(props: {
  readonly runs: readonly CalmRunSummary[];
  readonly expandedId: string | null;
  readonly openThreadId?: string | null;
  readonly onToggle: (id: string) => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
}): ReactElement {
  const { runs, expandedId, openThreadId, onToggle, onOpenRun } = props;
  if (runs.length === 1 && runs[0]) {
    return (
      <RunRow
        run={runs[0]}
        expanded
        canToggle={false}
        openThreadId={openThreadId}
        onToggle={() => undefined}
        onOpenRun={onOpenRun}
      />
    );
  }
  return (
    <>
      {runs.map((run) => (
        <RunRow
          key={run.runId}
          run={run}
          expanded={expandedId === run.runId}
          canToggle
          openThreadId={openThreadId}
          onToggle={() => onToggle(run.runId)}
          onOpenRun={onOpenRun}
        />
      ))}
    </>
  );
}

function RunDrawer(props: {
  readonly status: StatusPillModel;
  readonly openThreadId?: string | null;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const runs = props.status.runs ?? [];
  const active = runs.filter((r) => r.state !== "done");
  const done = runs.filter((r) => r.state === "done");
  const primary = active.length > 0 ? active : done;
  const earlier = active.length > 0 ? done : [];
  const [expandedId, setExpandedId] = useState<string | null>(
    () => primary[0]?.runId ?? null,
  );
  const [showEarlier, setShowEarlier] = useState(false);

  const toggle = (id: string): void => {
    props.onBeforeLayoutChange();
    setExpandedId((prev) => (prev === id ? null : id));
  };

  return (
    <section className="tec-drawer" aria-label="Agent activity">
      {props.status.drawerOfflineHandoff ? (
        <OfflineDrawerBody
          copyText={props.status.copyText}
          onCopyFallback={props.onCopyFallback}
        />
      ) : (
        <PrimaryRunsBody
          runs={primary}
          expandedId={expandedId}
          openThreadId={props.openThreadId}
          onToggle={toggle}
          onOpenRun={props.onOpenRun}
        />
      )}
      {earlier.length > 0 && (
        <div className="tec-earlier">
          <button
            type="button"
            className="tec-earlier-btn"
            aria-expanded={showEarlier}
            onClick={() => {
              props.onBeforeLayoutChange();
              setShowEarlier((prev) => !prev);
            }}
          >
            <span>Earlier · {earlier.length}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          {showEarlier &&
            earlier.map((run) => (
              <RunRow
                key={run.runId}
                run={run}
                expanded={expandedId === run.runId}
                canToggle
                openThreadId={props.openThreadId}
                onToggle={() => toggle(run.runId)}
                onOpenRun={props.onOpenRun}
              />
            ))}
        </div>
      )}
    </section>
  );
}

function ShelfRow(props: {
  readonly item: StatusPillModel;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { item } = props;
  return (
    <div className="tec-shelf" data-tone={item.tone}>
      <div className="tec-left">
        <span
          className={item.busy ? "tec-dot is-busy" : "tec-dot"}
          data-tone={item.tone}
          aria-hidden="true"
        />
        <span className="tec-shelf-title">{item.text}</span>
      </div>
      <div className="tec-actions">
        <StatusActionButtons
          item={item}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
      </div>
    </div>
  );
}

function SecondaryReplyShelf(props: {
  readonly label: string;
  readonly action: StatusPillAction;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
}): ReactElement {
  return (
    <div className="tec-shelf" data-tone="accent">
      <div className="tec-left">
        <span className="tec-dot" data-tone="accent" aria-hidden="true" />
        <span className="tec-shelf-title">Agent replied</span>
      </div>
      <div className="tec-actions">
        <button
          type="button"
          className="tec-chip is-accent"
          onClick={() => props.onStatusAction(props.action)}
        >
          {props.label}
        </button>
      </div>
    </div>
  );
}

function CopyFallbackPanel(props: {
  readonly text: string;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <section className="tec-drawer" aria-label="Copy fallback">
      <div className="tec-offline-body">
        <p className="tec-drawer-empty">
          Clipboard access is unavailable on this origin. Select and copy:
        </p>
        <textarea
          readOnly
          rows={3}
          className="tec-copy-fallback-area"
          value={props.text}
          onFocus={(ev) => ev.currentTarget.select()}
        />
        <div className="tec-drawer-ft">
          <button type="button" className="tec-chip" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>
    </section>
  );
}

function canRetractStatus(status: StatusPillModel): boolean {
  if (status.dismissKey) return false;
  if (status.action?.kind === "cancel_pick") return false;
  if (status.action?.kind === "cancel_capture") return false;
  if (status.action?.kind === "undo_delete") return false;
  return true;
}

function hasStatusDrawer(status: StatusPillModel): boolean {
  if (!status.drawerEnabled) return false;
  return (status.runs?.length ?? 0) > 0 || status.drawerOfflineHandoff === true;
}

function hasShelves(status: StatusPillModel): boolean {
  return Boolean(
    (status.secondaryLabel && status.secondaryAction) ||
    (status.extraStates && status.extraStates.length > 0),
  );
}

function isUrgentStatus(status: StatusPillModel): boolean {
  if (status.tone === "danger") return true;
  // Transient reconnect (`Reconnecting…`) is busy+warn; keep a tucked console
  // tucked instead of popping open during brief SSE drops.
  if (status.tone === "warn" && !status.busy) return true;
  const kind = status.action?.kind;
  return kind === "reload_revision" || kind === "open_thread";
}

function statusAttentionKey(status: StatusPillModel | null): string {
  if (!status) return "idle";
  const shelfKey = (status.extraStates ?? [])
    .map((item) => item.dismissKey ?? `${item.tone}:${item.text}`)
    .join("|");
  const secondaryKey = status.secondaryLabel ?? "";
  const urgentKey = isUrgentStatus(status)
    ? `${status.tone}:${status.text}:${status.action?.kind ?? ""}`
    : "calm";
  return `${urgentKey}#${secondaryKey}#${shelfKey}`;
}

function resolveCalmMeta(
  status: StatusPillModel,
  drawerOpen: boolean,
): string | null {
  if (drawerOpen) return null;
  return status.elapsedText ?? null;
}

function PrimaryLabel(props: {
  readonly status: StatusPillModel;
  readonly drawerOpen: boolean;
}): ReactElement {
  const { status, drawerOpen } = props;
  if (status.calmLabel) {
    const meta = resolveCalmMeta(status, drawerOpen);
    return (
      <span className="tec-label-wrap">
        <span className="tec-title">{status.calmLabel}</span>
        {meta && (
          <span
            className="tec-meta"
            data-just-now={status.elapsedIsJustNow ? "true" : undefined}
          >
            {meta}
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="tec-label-wrap">
      <span className="tec-title">{status.shortText ?? status.text}</span>
    </span>
  );
}

function renderConsoleHairline(
  status: StatusPillModel,
  activityBar: ActivityBarMode,
): ReactElement {
  if (status.drainDurationMs) {
    return (
      <div className="tec-rail is-draining is-active" aria-hidden="true">
        <div
          key={`${status.tone}:${status.text}:${status.drainDurationMs}`}
          className="tec-fill is-draining"
          data-tone={status.tone}
          style={{ animationDuration: `${status.drainDurationMs}ms` }}
        />
      </div>
    );
  }
  const active =
    activityBar !== "off" && (status.busy || status.tone === "danger");
  const fillClass = status.busy
    ? `tec-fill is-busy is-${activityBar}`
    : "tec-fill";
  return (
    <div
      className={active ? "tec-rail is-active" : "tec-rail"}
      aria-hidden="true"
    >
      <div className={fillClass} data-tone={status.tone} />
    </div>
  );
}

function PrimaryRow(props: {
  readonly status: StatusPillModel;
  readonly hasDrawer: boolean;
  readonly drawerOpen: boolean;
  readonly retractable: boolean;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { status, hasDrawer, drawerOpen, retractable } = props;
  const showWindowControls = hasDrawer || retractable;
  const showChipSep = hasInlineChips(status) && showWindowControls;
  return (
    <div className="tec-row" data-tone={status.tone}>
      {hasDrawer ? (
        <button
          type="button"
          className="tec-left tec-left-trigger"
          aria-expanded={drawerOpen}
          onClick={props.onToggleDrawer}
        >
          <StatusPips status={status} />
          <PrimaryLabel status={status} drawerOpen={drawerOpen} />
        </button>
      ) : (
        <div className="tec-left">
          <StatusPips status={status} />
          <PrimaryLabel status={status} drawerOpen={false} />
        </div>
      )}

      <div className="tec-actions">
        <StatusActionButtons
          item={status}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
        {showChipSep && <span className="tec-sep" aria-hidden="true" />}
        {hasDrawer && (
          <button
            type="button"
            className="tec-ic-btn"
            aria-label="Toggle run list"
            title="Toggle run list · W"
            aria-expanded={drawerOpen}
            onClick={props.onToggleDrawer}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        )}
        {retractable && (
          <button
            type="button"
            className="tec-ic-btn"
            aria-label="Retract status console"
            title="Minimize status bar · Shift+W"
            onClick={props.onTuck}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

function ConsoleTuckedContent(props: {
  readonly status: StatusPillModel;
  readonly onExpand: () => void;
}): ReactElement {
  const label =
    props.status.calmLabel ?? props.status.shortText ?? props.status.text;
  const meta = props.status.calmLabel ? props.status.elapsedText : undefined;
  return (
    <button
      type="button"
      className="tec-tuck-btn"
      aria-label="Expand status console"
      onClick={props.onExpand}
    >
      <StatusPips status={props.status} />
      <span className="tec-label-wrap">
        <span>{label}</span>
        {meta && <span className="tec-tuck-meta">{meta}</span>}
      </span>
    </button>
  );
}

function ConsoleShelves(props: {
  readonly status: StatusPillModel;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { status } = props;
  const extraStates = status.extraStates ?? [];
  return (
    <>
      {status.secondaryLabel && status.secondaryAction && (
        <SecondaryReplyShelf
          label={status.secondaryLabel}
          action={status.secondaryAction}
          onStatusAction={props.onStatusAction}
        />
      )}
      {extraStates.map((item) => (
        <ShelfRow
          key={item.dismissKey ?? `${item.tone}:${item.text}`}
          item={item}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
      ))}
    </>
  );
}

function useConsoleDismiss(
  active: boolean,
  consoleRef: { current: HTMLOutputElement | null },
  onDismiss: () => void,
): void {
  useEffect(() => {
    if (!active) return undefined;
    const onPointerDown = (ev: PointerEvent): void => {
      const node = consoleRef.current;
      if (!node) return;
      if (!ev.composedPath().includes(node)) {
        onDismiss();
      }
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      onDismiss();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, consoleRef, onDismiss]);
}

const MORPH_EASING = "300ms cubic-bezier(0.22, 1, 0.36, 1)";
const MORPH_TRANSITION = `width ${MORPH_EASING}, height ${MORPH_EASING}, border-radius ${MORPH_EASING}, box-shadow 220ms ease, background 220ms ease`;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function resolveShellClass(tucked: boolean, isCard: boolean): string {
  if (tucked) return "tec is-tucked";
  return isCard ? "tec is-card" : "tec";
}

function buildMorphKey(opts: {
  readonly status: StatusPillModel | null;
  readonly ui: ConsoleDerivedState;
  readonly visible: boolean;
  readonly drawerMorphTick: number;
}): string {
  if (!opts.visible || !opts.status) return "hidden";
  return [
    opts.ui.tucked ? "1" : "0",
    opts.ui.drawerOpen ? "1" : "0",
    opts.ui.copyFallbackText ? "1" : "0",
    String(opts.status.extraStates?.length ?? 0),
    opts.status.secondaryLabel ? "1" : "0",
    String(opts.drawerMorphTick),
  ].join(":");
}

function resolveRunAction(run: CalmRunSummary): StatusPillAction | null {
  const threadId = runThreadId(run);
  if (threadId) return { kind: "open_thread", threadId };
  if (run.href) return { kind: "navigate_href", href: run.href };
  return null;
}

function useConsoleMorph(
  consoleRef: { current: HTMLOutputElement | null },
  morphKey: string,
): { captureRect: () => void } {
  const prevRectRef = useRef<{ w: number; h: number } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const captureRect = useCallback((): void => {
    const el = consoleRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      prevRectRef.current = { w: rect.width, h: rect.height };
    }
  }, [consoleRef]);

  useLayoutEffect(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (morphKey === "hidden") {
      prevRectRef.current = null;
      return undefined;
    }
    const el = consoleRef.current;
    if (!el) return undefined;
    el.style.width = "";
    el.style.height = "";
    el.style.transition = "";
    const target = el.getBoundingClientRect();
    const nextW = Math.round(target.width);
    const nextH = Math.round(target.height);
    const prev = prevRectRef.current;
    prevRectRef.current = { w: nextW, h: nextH };
    if (
      !prev ||
      prefersReducedMotion() ||
      (Math.abs(prev.w - nextW) <= 1 && Math.abs(prev.h - nextH) <= 1)
    ) {
      return undefined;
    }
    el.style.transition = "none";
    el.style.width = `${Math.round(prev.w)}px`;
    el.style.height = `${Math.round(prev.h)}px`;
    el.getBoundingClientRect();
    el.style.transition = MORPH_TRANSITION;
    el.style.width = `${nextW}px`;
    el.style.height = `${nextH}px`;

    let finished = false;
    let timerId: number | null = null;
    const clearStyles = (): void => {
      if (finished) return;
      finished = true;
      el.removeEventListener("transitionend", onEnd);
      if (timerId !== null) window.clearTimeout(timerId);
      el.style.width = "";
      el.style.height = "";
      el.style.transition = "";
    };
    const onEnd = (ev: TransitionEvent): void => {
      if (
        ev.target === el &&
        (ev.propertyName === "width" || ev.propertyName === "height")
      ) {
        clearStyles();
      }
    };
    el.addEventListener("transitionend", onEnd);
    timerId = window.setTimeout(clearStyles, 340);
    cleanupRef.current = clearStyles;
    return clearStyles;
  }, [consoleRef, morphKey]);

  return { captureRect };
}

function ConsoleExpandedBody(props: {
  readonly status: StatusPillModel;
  readonly hasDrawer: boolean;
  readonly drawerOpen: boolean;
  readonly copyFallbackText: string | null;
  readonly openThreadId?: string | null;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string | null) => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
}): ReactElement {
  const { status, hasDrawer, drawerOpen, copyFallbackText } = props;
  return (
    <>
      <PrimaryRow
        status={status}
        hasDrawer={hasDrawer}
        drawerOpen={drawerOpen}
        retractable={canRetractStatus(status)}
        onToggleDrawer={props.onToggleDrawer}
        onTuck={props.onTuck}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
        onCopyFallback={(text) => props.onCopyFallback(text)}
      />
      <ConsoleShelves
        status={status}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
        onCopyFallback={(text) => props.onCopyFallback(text)}
      />
      {drawerOpen && (
        <RunDrawer
          status={status}
          openThreadId={props.openThreadId}
          onBeforeLayoutChange={props.onBeforeLayoutChange}
          onOpenRun={props.onOpenRun}
          onCopyFallback={(text) => props.onCopyFallback(text)}
        />
      )}
      {copyFallbackText && (
        <CopyFallbackPanel
          text={copyFallbackText}
          onClose={() => props.onCopyFallback(null)}
        />
      )}
    </>
  );
}

function resolveStatusSlotAttrs(slot: StatusSlot): {
  readonly edge: "top" | "bottom";
  readonly align: "left" | "center" | "right";
} {
  const edge = slot.startsWith("b") ? "bottom" : "top";
  if (slot.endsWith("l")) return { edge, align: "left" };
  if (slot.endsWith("r")) return { edge, align: "right" };
  return { edge, align: "center" };
}

function ConsoleShell(props: {
  readonly status: StatusPillModel;
  readonly tucked: boolean;
  readonly exited: boolean;
  readonly drawerOpen: boolean;
  readonly copyFallbackText: string | null;
  readonly openThreadId?: string | null;
  readonly statusSlot: StatusSlot;
  readonly activityBar: ActivityBarMode;
  readonly consoleRef: { current: HTMLOutputElement | null };
  readonly onExpand: () => void;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string | null) => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
}): ReactElement {
  const { status, tucked, drawerOpen, copyFallbackText } = props;
  const hasDrawer = hasStatusDrawer(status);
  const showDrawer = drawerOpen && hasDrawer;
  const isCard =
    !tucked && (showDrawer || Boolean(copyFallbackText) || hasShelves(status));
  const { edge, align } = resolveStatusSlotAttrs(props.statusSlot);
  return (
    <div
      className="tec-stage"
      data-pair-ignore="1"
      data-edge={edge}
      data-align={align}
      data-exited={props.exited ? "true" : undefined}
      aria-hidden={props.exited ? "true" : undefined}
      inert={props.exited || undefined}
    >
      <output
        ref={props.consoleRef}
        className={resolveShellClass(tucked, isCard)}
        aria-live="polite"
        data-tone={status.tone}
        data-edge={edge}
        data-activity-bar={props.activityBar}
        data-busy={status.busy ? "true" : undefined}
      >
        {tucked ? (
          <ConsoleTuckedContent status={status} onExpand={props.onExpand} />
        ) : (
          <ConsoleExpandedBody
            status={status}
            hasDrawer={hasDrawer}
            drawerOpen={showDrawer}
            copyFallbackText={copyFallbackText}
            openThreadId={props.openThreadId}
            onToggleDrawer={props.onToggleDrawer}
            onTuck={props.onTuck}
            onBeforeLayoutChange={props.onBeforeLayoutChange}
            onOpenRun={props.onOpenRun}
            onCopyFallback={props.onCopyFallback}
            onStatusAction={props.onStatusAction}
            onDismissWake={props.onDismissWake}
            onRetryWake={props.onRetryWake}
          />
        )}
        {renderConsoleHairline(status, props.activityBar)}
      </output>
    </div>
  );
}

interface ConsoleDerivedState {
  readonly attentionKey: string;
  readonly drawerOpen: boolean;
  readonly tucked: boolean;
  readonly copyFallbackText: string | null;
}

function deriveConsoleUiState(
  status: StatusPillModel | null,
  keys: {
    drawerOpen: boolean;
    tuckedForKey: string | null;
    copyFallback: { key: string; text: string } | null;
  },
): ConsoleDerivedState {
  const attentionKey = statusAttentionKey(status);
  if (!status) {
    return {
      attentionKey,
      drawerOpen: false,
      tucked: false,
      copyFallbackText: null,
    };
  }
  return {
    attentionKey,
    drawerOpen: hasStatusDrawer(status) && keys.drawerOpen,
    tucked: canRetractStatus(status) && keys.tuckedForKey === attentionKey,
    copyFallbackText:
      keys.copyFallback?.key === attentionKey ? keys.copyFallback.text : null,
  };
}

const selectViewportSizeKey = (snap: {
  readonly width: number;
  readonly height: number;
}): string => `${Math.round(snap.width)}x${Math.round(snap.height)}`;

function useConsolePreferences(): {
  readonly statusSlot: StatusSlot;
  readonly activityBar: ActivityBarMode;
} {
  const vpKey = useVisualViewportSelect(selectViewportSizeKey);
  const [, setPrefsTick] = useState(0);
  useEffect(() => subscribeOverlayPrefs(() => setPrefsTick((n) => n + 1)), []);
  const [vwStr, vhStr] = vpKey.split("x");
  const vw = Number(vwStr) || undefined;
  const vh = Number(vhStr) || undefined;
  return {
    statusSlot: readActiveStatusSlot(vw, vh),
    activityBar: readOverlayPrefs().activityBar,
  };
}

function readConsoleShortcutAction(event: Event): string | null {
  const detail: unknown = event instanceof CustomEvent ? event.detail : null;
  const action =
    typeof detail === "object" && detail !== null
      ? Reflect.get(detail, "action")
      : null;
  return typeof action === "string" ? action : null;
}

function useConsoleShortcuts(opts: {
  readonly visible: boolean;
  readonly canDrawer: boolean;
  readonly canTuck: boolean;
  readonly tucked: boolean;
  readonly onToggleDrawer: () => void;
  readonly onUntuckAndOpen: () => void;
  readonly onTuck: () => void;
  readonly onExpand: () => void;
}): void {
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });
  useEffect(() => {
    const onShortcut = (event: Event): void => {
      const cur = optsRef.current;
      if (!cur.visible) return;
      const action = readConsoleShortcutAction(event);
      if (action === "toggle_tuck") {
        if (cur.tucked) cur.onExpand();
        else if (cur.canTuck) cur.onTuck();
        return;
      }
      if (action === "toggle_drawer") {
        if (cur.tucked) cur.onUntuckAndOpen();
        else if (cur.canDrawer) cur.onToggleDrawer();
      }
    };
    window.addEventListener("pair-overlay:console-shortcut", onShortcut);
    return (): void => {
      window.removeEventListener("pair-overlay:console-shortcut", onShortcut);
    };
  }, []);
}

export function TopEdgeConsole(
  props: TopEdgeConsoleProps,
): ReactElement | null {
  const { status, hidden, openThreadId, onStatusAction } = props;
  const { statusSlot, activityBar } = useConsolePreferences();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tuckedForKey, setTuckedForKey] = useState<string | null>(null);
  const [drawerMorphTick, setDrawerMorphTick] = useState(0);
  const [copyFallback, setCopyFallback] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const consoleRef = useRef<HTMLOutputElement | null>(null);
  const ui = deriveConsoleUiState(status, {
    drawerOpen,
    tuckedForKey,
    copyFallback,
  });

  const visible = Boolean(status && !hidden);
  const morphKey = buildMorphKey({ status, ui, visible, drawerMorphTick });
  const { captureRect } = useConsoleMorph(consoleRef, morphKey);

  const bumpDrawerMorph = useCallback((): void => {
    captureRect();
    setDrawerMorphTick((n) => n + 1);
  }, [captureRect]);

  const collapseOverlayPanels = useCallback((): void => {
    captureRect();
    setDrawerOpen(false);
    setCopyFallback(null);
  }, [captureRect]);

  const handleExpand = useCallback((): void => {
    captureRect();
    setTuckedForKey(null);
  }, [captureRect]);

  const handleToggleDrawer = useCallback((): void => {
    captureRect();
    setDrawerOpen((prev) => !prev);
  }, [captureRect]);

  const handleTuck = useCallback((): void => {
    captureRect();
    setDrawerOpen(false);
    setCopyFallback(null);
    setTuckedForKey(ui.attentionKey);
  }, [captureRect, ui.attentionKey]);

  const handleUntuckAndOpen = useCallback((): void => {
    captureRect();
    setTuckedForKey(null);
    if (status && hasStatusDrawer(status)) setDrawerOpen(true);
  }, [captureRect, status]);

  useConsoleShortcuts({
    visible,
    canDrawer: Boolean(status && hasStatusDrawer(status)),
    canTuck: Boolean(status && canRetractStatus(status)),
    tucked: ui.tucked,
    onToggleDrawer: handleToggleDrawer,
    onUntuckAndOpen: handleUntuckAndOpen,
    onTuck: handleTuck,
    onExpand: handleExpand,
  });

  const dismissActive =
    visible && !ui.tucked && (ui.drawerOpen || Boolean(ui.copyFallbackText));
  useConsoleDismiss(dismissActive, consoleRef, collapseOverlayPanels);

  const handleOpenRun = useCallback(
    (run: CalmRunSummary): void => {
      const action = resolveRunAction(run);
      if (!action) return;
      captureRect();
      setDrawerOpen(false);
      onStatusAction(action);
    },
    [captureRect, onStatusAction],
  );

  const { value: activeStatus, exited } = useRetainedExit(
    status ?? undefined,
    visible,
  );
  if (!activeStatus) return null;

  return (
    <ConsoleShell
      status={activeStatus}
      tucked={ui.tucked}
      exited={exited}
      drawerOpen={ui.drawerOpen && !exited}
      copyFallbackText={ui.copyFallbackText}
      openThreadId={openThreadId}
      statusSlot={statusSlot}
      activityBar={activityBar}
      consoleRef={consoleRef}
      onExpand={handleExpand}
      onToggleDrawer={handleToggleDrawer}
      onTuck={handleTuck}
      onBeforeLayoutChange={bumpDrawerMorph}
      onOpenRun={handleOpenRun}
      onCopyFallback={(text) => {
        captureRect();
        setCopyFallback(text ? { key: ui.attentionKey, text } : null);
      }}
      onStatusAction={onStatusAction}
      onDismissWake={props.onDismissWake}
      onRetryWake={props.onRetryWake}
    />
  );
}
