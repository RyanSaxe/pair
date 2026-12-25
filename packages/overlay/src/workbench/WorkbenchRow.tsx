/** The row, list, and toast markup every Workbench tab shares. */
import type { ReactElement, ReactNode, RefObject } from "react";
import { formatCompactAge } from "../state/timeFormat.ts";
import { keepSearchFocus } from "./workbenchNav.ts";

export function ListRow(props: {
  readonly rowRef?: RefObject<HTMLButtonElement | null>;
  readonly className?: string;
  readonly rowKey: string;
  readonly title: string;
  readonly selected: boolean;
  readonly unread: boolean;
  readonly updatedAt: string;
  readonly icon: ReactElement;
  readonly tone?: "ask";
  readonly marks: ReactNode;
  readonly dataAttrs?: Readonly<Record<string, string | undefined>>;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const { title, unread } = props;
  const age = formatCompactAge(props.updatedAt);
  return (
    <button
      ref={props.rowRef}
      type="button"
      role="tab"
      className={props.className ?? "cw-row ov-col ov-block ov-fg-2 ov-gap-2"}
      aria-selected={props.selected}
      data-flip-key={props.rowKey}
      data-unread={unread ? "" : undefined}
      {...props.dataAttrs}
      title={title}
      onMouseDown={keepSearchFocus}
      onClick={props.onSelect}
      onDoubleClick={props.onOpen}
    >
      <span className="ov-row ov-min0 ov-gap-6">
        <span
          className="cw-unread-gutter ov-center ov-fixed"
          aria-hidden="true"
        >
          {unread && <span className="cw-dot ov-fixed" />}
        </span>
        <span className="ic" data-tone={props.tone} aria-hidden="true">
          {props.icon}
        </span>
        <span className="cw-row-t ov-truncate ov-fill ov-fg-2">{title}</span>
        <span className="ov-inline ov-fixed ov-gap-5">
          {age && <span className="cw-row-age ov-num ov-fg-3">{age}</span>}
          {props.marks}
        </span>
      </span>
      <span className="cw-row-bottom ov-split ov-min0">{props.children}</span>
    </button>
  );
}

/** Rows as a vertical tab list, or a line saying why there are none. */
export function RowList(props: {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly label: string;
  readonly emptyLabel: string;
  readonly isEmpty: boolean;
  readonly children: ReactNode;
}): ReactElement {
  if (props.isEmpty) {
    return <div className="cw-empty ov-fg-3">{props.emptyLabel}</div>;
  }
  return (
    <div
      ref={props.listRef}
      role="tablist"
      aria-orientation="vertical"
      aria-label={props.label}
    >
      {props.children}
    </div>
  );
}

export function UndoToast(props: {
  readonly className?: string;
  readonly label: string;
  readonly onUndo: () => void;
}): ReactElement {
  return (
    <output
      className={
        props.className ?? "cw-toast ov-row ov-nowrap ov-fg-2 ov-gap-8"
      }
    >
      <span>{props.label}</span>
      <button type="button" onClick={props.onUndo}>
        Undo
      </button>
    </output>
  );
}
