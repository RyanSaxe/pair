/**
 * Unified Top-Edge Console: floating .ink sibling of the Pair dock.
 * Renders live agent runs (with unified single-click run rows and aligned step
 * timelines), attached hairline shelves (thread reply jump, past round/revision
 * read-only notice, stacked alerts), offline copy fallback, delete undo drain,
 * and floating micro-pill minimization with zero host layout shift.
 */
import type { ReactElement } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Minus } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import type { CalmRunSummary } from "../state/calmStatus.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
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
        No live agent is connected. Your comments stay saved as drafts until an
        agent reconnects or you paste a handoff.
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
            onClick={() => setShowEarlier((prev) => !prev)}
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
  if (status.tone === "danger" || status.tone === "warn") return true;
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

function renderConsoleHairline(status: StatusPillModel): ReactElement | null {
  if (status.drainDurationMs) {
    return (
      <div className="tec-rail" aria-hidden="true">
        <div
          key={`${status.tone}:${status.text}:${status.drainDurationMs}`}
          className="tec-fill is-draining"
          data-tone={status.tone}
          style={{ animationDuration: `${status.drainDurationMs}ms` }}
        />
      </div>
    );
  }
  if (status.busy || status.tone === "danger") {
    return (
      <div className="tec-rail" aria-hidden="true">
        <div
          className={status.busy ? "tec-fill is-busy" : "tec-fill"}
          data-tone={status.tone}
        />
      </div>
    );
  }
  return null;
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
            onClick={props.onTuck}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

function ConsoleTuckedBar(props: {
  readonly status: StatusPillModel;
  readonly onExpand: () => void;
}): ReactElement {
  const label =
    props.status.calmLabel ?? props.status.shortText ?? props.status.text;
  const meta = props.status.calmLabel ? props.status.elapsedText : undefined;
  return (
    <div className="tec-stage" data-pair-ignore="1">
      <output className="tec is-tucked" aria-live="polite">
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
        {renderConsoleHairline(props.status)}
      </output>
    </div>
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

function swallowNextOutsideClick(): void {
  let timerId: number | null = null;
  const stopClick = (ev: MouseEvent): void => {
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    cleanup();
  };
  const cleanup = (): void => {
    window.removeEventListener("click", stopClick, true);
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };
  window.addEventListener("click", stopClick, true);
  timerId = window.setTimeout(cleanup, 400);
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
        swallowNextOutsideClick();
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

function ConsoleExpanded(props: {
  readonly status: StatusPillModel;
  readonly drawerOpen: boolean;
  readonly copyFallbackText: string | null;
  readonly openThreadId?: string | null;
  readonly consoleRef: { current: HTMLOutputElement | null };
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string | null) => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
}): ReactElement {
  const { status, drawerOpen, copyFallbackText } = props;
  const hasDrawer = hasStatusDrawer(status);
  const retractable = canRetractStatus(status);
  const isCard =
    (drawerOpen && hasDrawer) ||
    Boolean(copyFallbackText) ||
    hasShelves(status);
  return (
    <div className="tec-stage" data-pair-ignore="1">
      <output
        ref={props.consoleRef}
        className={isCard ? "tec is-card" : "tec"}
        aria-live="polite"
        data-tone={status.tone}
        data-busy={status.busy ? "true" : undefined}
      >
        <PrimaryRow
          status={status}
          hasDrawer={hasDrawer}
          drawerOpen={drawerOpen && hasDrawer}
          retractable={retractable}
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
        {drawerOpen && hasDrawer && (
          <RunDrawer
            status={status}
            openThreadId={props.openThreadId}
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
        {renderConsoleHairline(status)}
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
    drawerOpenForKey: string | null;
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
    drawerOpen:
      hasStatusDrawer(status) && keys.drawerOpenForKey === attentionKey,
    tucked: canRetractStatus(status) && keys.tuckedForKey === attentionKey,
    copyFallbackText:
      keys.copyFallback?.key === attentionKey ? keys.copyFallback.text : null,
  };
}

export function TopEdgeConsole(
  props: TopEdgeConsoleProps,
): ReactElement | null {
  const { status, hidden, openThreadId, onStatusAction } = props;
  const [drawerOpenForKey, setDrawerOpenForKey] = useState<string | null>(null);
  const [tuckedForKey, setTuckedForKey] = useState<string | null>(null);
  const [copyFallback, setCopyFallback] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const consoleRef = useRef<HTMLOutputElement | null>(null);
  const ui = deriveConsoleUiState(status, {
    drawerOpenForKey,
    tuckedForKey,
    copyFallback,
  });

  const collapseOverlayPanels = useCallback((): void => {
    setDrawerOpenForKey(null);
    setCopyFallback(null);
  }, []);

  useConsoleDismiss(
    Boolean(
      status && !hidden && !ui.tucked && (ui.drawerOpen || ui.copyFallbackText),
    ),
    consoleRef,
    collapseOverlayPanels,
  );

  const handleOpenRun = useCallback(
    (run: CalmRunSummary): void => {
      const threadId = runThreadId(run);
      if (threadId) {
        setDrawerOpenForKey(null);
        onStatusAction({ kind: "open_thread", threadId });
        return;
      }
      if (run.href) {
        setDrawerOpenForKey(null);
        onStatusAction({ kind: "navigate_href", href: run.href });
      }
    },
    [onStatusAction],
  );

  if (!status || hidden) return null;
  if (ui.tucked) {
    return (
      <ConsoleTuckedBar
        status={status}
        onExpand={() => setTuckedForKey(null)}
      />
    );
  }

  return (
    <ConsoleExpanded
      status={status}
      drawerOpen={ui.drawerOpen}
      copyFallbackText={ui.copyFallbackText}
      openThreadId={openThreadId}
      consoleRef={consoleRef}
      onToggleDrawer={() =>
        setDrawerOpenForKey((prev) =>
          prev === ui.attentionKey ? null : ui.attentionKey,
        )
      }
      onTuck={() => {
        setDrawerOpenForKey(null);
        setCopyFallback(null);
        setTuckedForKey(ui.attentionKey);
      }}
      onOpenRun={handleOpenRun}
      onCopyFallback={(text) =>
        setCopyFallback(text ? { key: ui.attentionKey, text } : null)
      }
      onStatusAction={onStatusAction}
      onDismissWake={props.onDismissWake}
      onRetryWake={props.onRetryWake}
    />
  );
}
