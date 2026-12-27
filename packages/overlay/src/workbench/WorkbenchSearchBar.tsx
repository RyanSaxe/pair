import type { ReactElement } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Fold } from "../components/OverlayControls.tsx";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import { keepSearchFocus } from "./workbenchStore.ts";

export function hasHeaderMatchNav(ctx: WorkbenchContextValue): boolean {
  return (
    !ctx.isNarrow &&
    ctx.paneVisible &&
    ctx.model.state.matchTotal > 0 &&
    Boolean(ctx.onStepMatch)
  );
}

export function SearchClearButton(props: {
  readonly visible: boolean;
}): ReactElement | null {
  const { props: sheet, handlers } = useWorkbenchContext();
  if (!props.visible) return null;
  return (
    <span className="cw-q-clear-wrap ov-inline ov-fixed">
      <button
        type="button"
        className="cw-q-clear ov-glyph ov-fg-3"
        tabIndex={-1}
        aria-label="Clear search"
        data-tip="Clear search"
        onMouseDown={keepSearchFocus}
        onClick={() => {
          sheet.workbenchStore.dispatch({
            type: "set_query",
            query: "",
            caret: 0,
          });
          handlers.focusSearch();
        }}
      >
        <X size={13} aria-hidden="true" />
      </button>
      <span className="cw-q-clear-sep ov-fixed" aria-hidden="true" />
    </span>
  );
}

export function WorkbenchMatchNav(props: {
  readonly visible: boolean;
}): ReactElement | null {
  const { model, onStepMatch } = useWorkbenchContext();
  const { matchTotal, matchIndex } = model.state;
  const presence = useFoldPresence(
    props.visible ? { matchTotal, matchIndex } : null,
    MOTION_MENU_EXIT_MS,
    { animateOnMount: true },
  );
  if (!presence.mounted || !presence.value || !onStepMatch) return null;
  const active = presence.value;
  const stepButton = (delta: -1 | 1): ReactElement => {
    const label = delta < 0 ? "Previous match" : "Next match";
    return (
      <button
        type="button"
        className="cw-match-btn ov-glyph ov-fg-2"
        aria-label={label}
        data-tip={`${label} (Ctrl+${delta < 0 ? "P" : "N"})`}
        onMouseDown={keepSearchFocus}
        onClick={() => onStepMatch(delta)}
      >
        {delta < 0 ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
    );
  };
  return (
    <div
      className="cw-match-nav ov-inline ov-fixed ov-fg-2"
      aria-label="Search matches"
      data-open={presence.open ? "true" : "false"}
      aria-hidden={!props.visible || undefined}
      inert={!props.visible || undefined}
    >
      <span className="cw-match-count ov-num ov-nowrap ov-fg-3">
        <span className="ov-fg">{active.matchIndex + 1}</span>
        <span className="cw-match-sep-ch">/</span>
        <span>{active.matchTotal}</span>
      </span>
      <span className="cw-match-div ov-fixed" aria-hidden="true" />
      {stepButton(-1)}
      {stepButton(1)}
    </div>
  );
}

export function WorkbenchPaneFindBar(): ReactElement | null {
  const { props: sheet, model, isNarrow, onStepMatch } = useWorkbenchContext();
  const { searchText } = model.data.parsedQuery;
  const { matchTotal, matchIndex } = model.state;
  const active = isNarrow && model.selected !== null && searchText !== "";
  const hasMatches = matchTotal > 0 && Boolean(onStepMatch);
  return (
    <Fold
      className="cw-find-fold ov-fixed"
      innerClassName="cw-find-fold-inner"
      open={active}
    >
      <search
        className="cw-find-bar ov-split ov-min0 ov-gap-8"
        aria-label="In-item search matches"
      >
        <div className="cw-find-chip ov-inline ov-min0">
          <button
            type="button"
            className="cw-find-query ov-inline ov-min0 ov-gap-6"
            aria-label={`Search query ${searchText}, return to results`}
            onClick={() => sheet.workbenchStore.patch({ mobileView: "list" })}
          >
            <Search
              size={13}
              className="cw-find-ic ov-fixed"
              aria-hidden="true"
            />
            <span className="cw-find-term ov-truncate">{searchText}</span>
          </button>
          <button
            type="button"
            className="cw-find-clear ov-glyph ov-fg-3"
            aria-label="Clear search"
            onClick={() =>
              sheet.workbenchStore.dispatch({
                type: "set_query",
                query: "",
                caret: 0,
              })
            }
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
        <div
          className="cw-find-stepper ov-inline ov-fixed"
          aria-label="Search matches"
        >
          <span
            className="cw-find-count ov-num ov-nowrap ov-fg-3"
            aria-live="polite"
          >
            {matchTotal > 0 ? (
              <>
                <span className="ov-fg">{matchIndex + 1}</span>
                <span className="cw-match-sep-ch">/</span>
                <span>{matchTotal}</span>
              </>
            ) : (
              "0/0"
            )}
          </span>
          <span className="cw-match-div ov-fixed" aria-hidden="true" />
          <button
            type="button"
            className="cw-find-btn ov-glyph ov-fg-2"
            aria-label="Previous match"
            disabled={!hasMatches}
            onClick={() => onStepMatch?.(-1)}
          >
            <ChevronUp size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="cw-find-btn ov-glyph ov-fg-2"
            aria-label="Next match"
            disabled={!hasMatches}
            onClick={() => onStepMatch?.(1)}
          >
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        </div>
      </search>
    </Fold>
  );
}
