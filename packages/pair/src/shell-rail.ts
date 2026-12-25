import { deriveLiveness } from "@ryansaxe/pair-protocol";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { countLabel } from "./cards/markup.ts";
import type { PairRound, PairSession } from "./session-types.ts";
import { buildSessionRoute, roundRoute } from "./shared/routes.ts";
import { renderIcon, renderNavList } from "./shell-nav.ts";
import type { NavContext } from "./shell-nav.ts";

const SESSION_GROUPS = [
  ["live", "Live"],
  ["offline", "Offline"],
  ["archived", "Archived"],
] as const;

function renderSessionPopover(
  sessions: readonly PairSession[],
  currentId: string,
): string {
  return SESSION_GROUPS.map(([liveness, label]) => {
    const isLive = liveness === "live";
    const rows = sessions
      .filter((session) => deriveLiveness(session) === liveness)
      .map(({ id, title, round }) => {
        const dot = isLive ? "" : '<span class="pair-dot"></span>';
        const sub = isLive ? "" : `<div class="pair-s">Round ${round}</div>`;
        const check = id === currentId ? renderIcon("check", "chk") : "";
        return `<a class="pair-pop-row" href="/s/${encodeURIComponent(id)}">${dot}<span class="pair-grow"><div class="pair-t">${escapeHtml(title)}</div>${sub}</span>${check}</a>`;
      });
    return rows.length > 0
      ? `<div class="pair-pop-h">${label}</div>${rows.join("")}`
      : "";
  }).join("");
}

export function formatRoundMeta(
  session: PairSession,
  round: PairRound,
): string {
  const fallback = round.number === session.round ? "Latest" : "";
  return round.label?.trim() || fallback;
}

export function renderRoundPopover(
  session: PairSession,
  activeRound: number,
): string {
  const latestHidden = activeRound === session.round ? " hidden" : "";
  const rows = session.rounds
    .toSorted((a, b) => b.number - a.number)
    .map((round) => {
      const firstPage =
        round.number === session.round ? undefined : round.pages[0];
      const meta =
        formatRoundMeta(session, round) ||
        countLabel(round.pages.length, "page");
      const check =
        round.number === activeRound ? renderIcon("check", "chk") : "";
      return `<a class="pair-pop-row" data-round="${round.number}" data-key="r${round.number}" href="${roundRoute(session, round.number, firstPage?.id)}"><span class="pair-grow"><div class="pair-t">Round ${round.number}</div></span><span class="pair-s">${escapeHtml(meta)}</span>${check}</a>`;
    });
  const exportHref = `/api/pair/sessions/${encodeURIComponent(session.id)}/export?round=${activeRound}`;
  return `<a class="pair-pop-row pair-pop-latest" id="pairGoLatest" data-key="latest" href="${buildSessionRoute(session.id, { view: "agreed" })}"${latestHidden}><span class="pair-grow"><div class="pair-t">Go to Latest (Round ${session.round})</div></span></a><div class="pair-pop-sep"${latestHidden}></div>${rows.join("")}<div class="pair-pop-sep"></div><a class="pair-pop-row pair-pop-export" id="pairExportRound" data-key="export" href="${exportHref}" download="${escapeHtml(`${session.id}-round-${activeRound}.html`)}"><span class="pair-grow"><div class="pair-t">Export round</div></span>${renderIcon("download")}</a>`;
}

export function renderRail(
  context: NavContext,
  allSessions: readonly PairSession[],
): string {
  const { session, round } = context;
  const isSnapshot = round.number !== session.round;
  const isLive = deriveLiveness(session) === "live";
  const meta = formatRoundMeta(session, round);
  return `<aside class="pair-rail" data-pair-ignore="1" aria-label="Session navigation">
      <div class="pair-rail-top">
        <button type="button" class="pair-ses-btn" data-open="session" aria-haspopup="true">
          ${isLive ? "" : '<span class="pair-dot" title="Offline"></span>'}
          <span class="pair-ses-name">${escapeHtml(session.title)}</span>
          ${renderIcon("updown")}
        </button>
        <div class="pair-pop" id="pairSessionPop" hidden>${renderSessionPopover(allSessions, session.id)}</div>
      </div>
      <div class="pair-round-wrap">
        <button type="button" class="pair-round-btn${isSnapshot ? " is-snapshot" : ""}" id="pairRoundBtn" data-open="round" aria-haspopup="true">
          <span class="pair-round-text"><span id="pairRoundNum">Round ${round.number}</span><small class="pair-round-meta" id="pairRoundMeta"${meta ? "" : " hidden"}>${escapeHtml(meta)}</small></span>
          <span class="pair-snapshot-badge" id="pairSnapshotBadge"${isSnapshot ? "" : " hidden"}>Snapshot</span>
          ${renderIcon("down")}
        </button>
        <div class="pair-pop" id="pairRoundPop" hidden>${renderRoundPopover(session, round.number)}</div>
      </div>
      <div class="pair-rail-label">Pages</div>
      <nav class="pair-nav" id="pairNav" aria-label="Pages">${renderNavList(context)}</nav>
    </aside>`;
}
