/**
 * Zero-dependency form, feedback, and table primitives for @/ui:
 * Button, Input, Textarea, Progress, Separator, Table, and DataTable.
 */
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  ReactElement,
  ReactNode,
  TableHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { useId, useMemo, useState } from "react";
import { isReadOnlyDocument } from "../hooks/useArtifactBridge.ts";
import { cx, FieldFrame } from "./shared.tsx";

export type ButtonVariant =
  | "default"
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "destructive";
export type ButtonSize = "sm" | "md" | "lg";
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = "default",
  size = "md",
  type = "button",
  className,
  ...rest
}: ButtonProps): ReactElement {
  return (
    <button
      {...rest}
      type={type}
      className={cx("pk-btn", className)}
      data-variant={variant}
      data-size={size}
    />
  );
}

interface FieldWrapperProps {
  label?: string;
  error?: string;
  hint?: string;
  wrapperClassName?: string;
  id?: string;
  "aria-describedby"?: string;
}

interface SharedFieldControl extends FieldWrapperProps {
  className?: string;
  disabled?: boolean;
  readOnly?: boolean;
  "aria-invalid"?: boolean | "false" | "true" | "grammar" | "spelling";
}

function useTextField<P extends SharedFieldControl>(
  baseClass: string,
  props: P,
) {
  const {
    label,
    error,
    hint,
    wrapperClassName,
    id,
    className,
    disabled,
    readOnly,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    ...rest
  } = props;
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const docReadOnly = isReadOnlyDocument();
  const isReadOnly = Boolean(docReadOnly || readOnly);
  const describedBy =
    [
      ariaDescribedBy,
      error ? `${fieldId}-error` : "",
      hint ? `${fieldId}-hint` : "",
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  return {
    frame: { fieldId, label, hint, error, wrapperClassName },
    elProps: {
      ...rest,
      id: fieldId,
      className: cx(baseClass, className),
      disabled: disabled || docReadOnly,
      readOnly: isReadOnly,
      "data-readonly": isReadOnly ? ("true" as const) : undefined,
      "aria-invalid": ariaInvalid ?? (error ? true : undefined),
      "aria-describedby": describedBy,
    },
  };
}

export interface InputProps
  extends InputHTMLAttributes<HTMLInputElement>, FieldWrapperProps {}
export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement>, FieldWrapperProps {}

export function Input(props: InputProps): ReactElement {
  const { frame, elProps } = useTextField("pk-input", props);
  return (
    <FieldFrame {...frame}>
      <input {...elProps} />
    </FieldFrame>
  );
}

export function Textarea(props: TextareaProps): ReactElement {
  const { frame, elProps } = useTextField("pk-textarea", props);
  return (
    <FieldFrame {...frame}>
      <textarea {...elProps} />
    </FieldFrame>
  );
}

export type ProgressTone = "accent" | "ok" | "warn" | "danger";
export interface ProgressProps {
  id?: string;
  value: number;
  max?: number;
  label?: string;
  showValue?: boolean;
  tone?: ProgressTone;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-valuetext"?: string;
}

function ProgressHead(props: {
  label?: string;
  show: boolean;
  pct: number;
}): ReactElement | null {
  if (!props.label && !props.show) return null;
  return (
    <div className="pk-progress-head">
      {props.label && <span className="pk-progress-label">{props.label}</span>}
      {props.show && <span className="pk-progress-val">{props.pct}%</span>}
    </div>
  );
}

export function Progress(props: ProgressProps): ReactElement {
  const safeMax = props.max && props.max > 0 ? props.max : 100;
  const clamped = Math.min(
    safeMax,
    Math.max(0, Number.isFinite(props.value) ? props.value : 0),
  );
  const showValue = props.showValue ?? Boolean(props.label);
  return (
    <div
      id={props.id}
      className={cx("pk-progress", props.className)}
      data-tone={props.tone ?? "accent"}
      style={props.style}
    >
      <ProgressHead
        label={props.label}
        show={showValue}
        pct={Math.round((clamped / safeMax) * 100)}
      />
      <progress
        className="pk-progress-bar"
        value={clamped}
        max={safeMax}
        aria-label={
          props["aria-label"] ??
          (props["aria-labelledby"] ? undefined : props.label)
        }
        aria-labelledby={props["aria-labelledby"]}
        aria-valuetext={props["aria-valuetext"]}
      />
    </div>
  );
}

export interface SeparatorProps {
  orientation?: "horizontal" | "vertical";
  decorative?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function Separator({
  orientation = "horizontal",
  decorative = false,
  className,
  style,
}: SeparatorProps): ReactElement {
  return (
    <div
      role={decorative ? "none" : "separator"}
      aria-orientation={decorative ? undefined : orientation}
      data-orientation={orientation}
      className={cx("pk-separator", className)}
      style={style}
    />
  );
}

export interface TableProps extends TableHTMLAttributes<HTMLTableElement> {
  caption?: string;
  wrapperClassName?: string;
}

export function Table({
  caption,
  wrapperClassName,
  className,
  children,
  ...rest
}: TableProps): ReactElement {
  const captionId = useId();
  const describedBy =
    [rest["aria-describedby"], caption ? captionId : ""]
      .filter(Boolean)
      .join(" ") || undefined;
  const wrap = (
    <div className={cx("pk-table-wrap", wrapperClassName)}>
      <table
        {...rest}
        className={cx("pk-table", className)}
        aria-label={
          caption ? (rest["aria-label"] ?? caption) : rest["aria-label"]
        }
        aria-describedby={describedBy}
      >
        {children}
      </table>
    </div>
  );
  if (!caption) return wrap;
  return (
    <div className="pk-table-block">
      <div id={captionId} className="pk-dt-caption">
        {caption}
      </div>
      {wrap}
    </div>
  );
}

export type CellScalar = string | number | boolean | null | undefined;
export interface DataTableColumn<Row> {
  key: string;
  header: ReactNode;
  align?: "left" | "right" | "center";
  sortable?: boolean;
  accessor?: (row: Row) => CellScalar;
  render?: (row: Row, index: number) => ReactNode;
}
export interface DataTableProps<Row extends object> {
  id?: string;
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  rowKey?: string | ((row: Row, index: number) => string | number);
  searchable?: boolean;
  searchPlaceholder?: string;
  sortable?: boolean;
  emptyMessage?: string;
  caption?: string;
  className?: string;
  style?: CSSProperties;
}

interface SortState {
  key: string;
  dir: "asc" | "desc";
}

const SORT_INFO = {
  asc: { glyph: "↑", ariaSort: "ascending" as const },
  desc: { glyph: "↓", ariaSort: "descending" as const },
  none: { glyph: "↕", ariaSort: "none" as const },
};

function resolveRowKey<Row extends object>(
  row: Row,
  index: number,
  rowKey?: DataTableProps<Row>["rowKey"],
): string | number {
  if (typeof rowKey === "function") return rowKey(row, index);
  if (typeof rowKey === "string") {
    const raw: unknown = Reflect.get(row, rowKey);
    if (typeof raw === "string" || typeof raw === "number") return raw;
    if (
      typeof raw === "boolean" ||
      typeof raw === "bigint" ||
      typeof raw === "symbol"
    ) {
      return String(raw);
    }
  }
  return index;
}

function serializeComplex(raw: unknown): string {
  if (typeof raw === "bigint" || typeof raw === "symbol") return raw.toString();
  try {
    return JSON.stringify(raw) ?? "";
  } catch {
    return "";
  }
}

function readRowValue<Row extends object>(
  row: Row,
  col: DataTableColumn<Row>,
): CellScalar {
  if (col.accessor) return col.accessor(row);
  const raw: unknown = Reflect.get(row, col.key);
  if (
    raw === null ||
    raw === undefined ||
    typeof raw === "string" ||
    typeof raw === "number" ||
    typeof raw === "boolean"
  ) {
    return raw;
  }
  return serializeComplex(raw);
}

const isNullish = (v: CellScalar): boolean => v === null || v === undefined;

function compareScalars(
  a: CellScalar,
  b: CellScalar,
  dir: "asc" | "desc",
): number {
  if (isNullish(a) && isNullish(b)) return 0;
  if (isNullish(a)) return 1;
  if (isNullish(b)) return -1;
  if (a === b) return 0;
  const factor = dir === "asc" ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return (a - b) * factor;
  return (
    String(a).localeCompare(String(b), undefined, {
      numeric: true,
      sensitivity: "base",
    }) * factor
  );
}

const formatScalar = (v: CellScalar): string => (isNullish(v) ? "" : String(v));

function nextSort(prev: SortState | null, key: string): SortState | null {
  if (!prev || prev.key !== key) return { key, dir: "asc" };
  return prev.dir === "asc" ? { key, dir: "desc" } : null;
}

export function DataTable<Row extends object>(
  props: DataTableProps<Row>,
): ReactElement {
  const {
    columns,
    rows,
    rowKey,
    searchable = false,
    searchPlaceholder = "Filter rows…",
    sortable = false,
    emptyMessage = "No matching rows",
    caption,
    className,
    style,
  } = props;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortState | null>(null);
  const captionId = useId();

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? rows.filter((r) =>
          columns.some((c) =>
            formatScalar(readRowValue(r, c)).toLowerCase().includes(q),
          ),
        )
      : [...rows];
    const sortCol = sort ? columns.find((c) => c.key === sort.key) : undefined;
    return sort && sortCol
      ? filtered.toSorted((a, b) =>
          compareScalars(
            readRowValue(a, sortCol),
            readRowValue(b, sortCol),
            sort.dir,
          ),
        )
      : filtered;
  }, [columns, query, rows, sort]);

  return (
    <div id={props.id} className={cx("pk-datatable", className)} style={style}>
      {caption && (
        <div id={captionId} className="pk-dt-caption">
          {caption}
        </div>
      )}
      {searchable && (
        <div className="pk-table-toolbar">
          <input
            type="search"
            className="pk-input pk-table-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
          />
          <span className="pk-table-count">
            {visibleRows.length} / {rows.length}
          </span>
        </div>
      )}
      <Table
        aria-label={caption}
        aria-describedby={caption ? captionId : undefined}
      >
        <thead>
          <tr>
            {columns.map((col) => {
              const canSort = col.sortable ?? sortable;
              const info = SORT_INFO[sort?.key === col.key ? sort.dir : "none"];
              return (
                <th
                  key={col.key}
                  scope="col"
                  style={col.align ? { textAlign: col.align } : undefined}
                  aria-sort={canSort ? info.ariaSort : undefined}
                >
                  {canSort ? (
                    <button
                      type="button"
                      className="pk-table-sort-btn"
                      onClick={() => setSort((p) => nextSort(p, col.key))}
                    >
                      <span>{col.header}</span>
                      <span className="pk-table-sort-icon" aria-hidden="true">
                        {info.glyph}
                      </span>
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visibleRows.length === 0 ? (
            <tr>
              <td
                className="pk-table-empty"
                colSpan={Math.max(1, columns.length)}
              >
                {emptyMessage}
              </td>
            </tr>
          ) : (
            visibleRows.map((row, idx) => (
              <tr key={resolveRowKey(row, idx, rowKey)}>
                {columns.map((col) => (
                  <td
                    key={col.key}
                    style={col.align ? { textAlign: col.align } : undefined}
                  >
                    {col.render
                      ? col.render(row, idx)
                      : formatScalar(readRowValue(row, col))}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </Table>
    </div>
  );
}
