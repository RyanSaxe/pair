/**
 * Zero-dependency form and data primitives for @/ui: Button, Input, Textarea,
 * Table, DataTable, Progress, Separator, and Alert.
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
import { cx } from "./classNames.ts";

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

export function Button(props: ButtonProps): ReactElement {
  const {
    variant = "default",
    size = "md",
    type = "button",
    className,
    children,
    ...rest
  } = props;
  return (
    <button
      {...rest}
      type={type}
      className={cx("pk-btn", className)}
      data-variant={variant}
      data-size={size}
    >
      {children}
    </button>
  );
}

interface FieldMeta {
  fieldId: string;
  label?: string;
  error?: string;
  hint?: string;
  wrapperClassName?: string;
  errorId?: string;
  hintId?: string;
  describedBy?: string;
}

function buildFieldMeta(input: {
  id: string | undefined;
  generatedId: string;
  label: string | undefined;
  error: string | undefined;
  hint: string | undefined;
  wrapperClassName: string | undefined;
  ariaDescribedBy: string | undefined;
}): FieldMeta {
  const fieldId = input.id ?? input.generatedId;
  const errorId = input.error ? `${fieldId}-error` : undefined;
  const hintId = input.hint ? `${fieldId}-hint` : undefined;
  const describedBy =
    [input.ariaDescribedBy, errorId, hintId].filter(Boolean).join(" ") ||
    undefined;
  return {
    fieldId,
    label: input.label,
    error: input.error,
    hint: input.hint,
    wrapperClassName: input.wrapperClassName,
    errorId,
    hintId,
    describedBy,
  };
}

function FieldFrame(props: {
  meta: FieldMeta;
  control: ReactElement;
}): ReactElement {
  const { meta, control } = props;
  if (!meta.label && !meta.error && !meta.hint) return control;
  return (
    <div className={cx("pk-field", meta.wrapperClassName)}>
      {meta.label && (
        <label className="pk-field-label" htmlFor={meta.fieldId}>
          {meta.label}
        </label>
      )}
      {control}
      {meta.hint && (
        <p id={meta.hintId} className="pk-field-hint">
          {meta.hint}
        </p>
      )}
      {meta.error && (
        <p id={meta.errorId} className="pk-field-error" role="alert">
          {meta.error}
        </p>
      )}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
  wrapperClassName?: string;
}

export function Input(props: InputProps): ReactElement {
  const {
    label,
    error,
    hint,
    wrapperClassName,
    id,
    className,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    ...rest
  } = props;
  const generatedId = useId();
  const meta = buildFieldMeta({
    id,
    generatedId,
    label,
    error,
    hint,
    wrapperClassName,
    ariaDescribedBy,
  });

  return (
    <FieldFrame
      meta={meta}
      control={
        <input
          {...rest}
          id={meta.fieldId}
          className={cx("pk-input", className)}
          aria-invalid={ariaInvalid ?? (error ? true : undefined)}
          aria-describedby={meta.describedBy}
        />
      }
    />
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
  wrapperClassName?: string;
}

export function Textarea(props: TextareaProps): ReactElement {
  const {
    label,
    error,
    hint,
    wrapperClassName,
    id,
    className,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    ...rest
  } = props;
  const generatedId = useId();
  const meta = buildFieldMeta({
    id,
    generatedId,
    label,
    error,
    hint,
    wrapperClassName,
    ariaDescribedBy,
  });

  return (
    <FieldFrame
      meta={meta}
      control={
        <textarea
          {...rest}
          id={meta.fieldId}
          className={cx("pk-textarea", className)}
          aria-invalid={ariaInvalid ?? (error ? true : undefined)}
          aria-describedby={meta.describedBy}
        />
      }
    />
  );
}

export interface TableProps extends TableHTMLAttributes<HTMLTableElement> {
  caption?: string;
  wrapperClassName?: string;
}

export function Table(props: TableProps): ReactElement {
  const { caption, wrapperClassName, className, children, ...rest } = props;
  const captionId = useId();
  if (!caption) {
    return (
      <div className={cx("pk-table-wrap", wrapperClassName)}>
        <table {...rest} className={cx("pk-table", className)}>
          {children}
        </table>
      </div>
    );
  }
  const existingDescribedBy = rest["aria-describedby"];
  const describedBy = existingDescribedBy
    ? `${existingDescribedBy} ${captionId}`
    : captionId;
  return (
    <div className="pk-table-block">
      <div id={captionId} className="pk-dt-caption">
        {caption}
      </div>
      <div className={cx("pk-table-wrap", wrapperClassName)}>
        <table
          {...rest}
          className={cx("pk-table", className)}
          aria-label={rest["aria-label"] ?? caption}
          aria-describedby={describedBy}
        >
          {children}
        </table>
      </div>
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

function resolveRowKey<Row extends object>(
  row: Row,
  index: number,
  rowKey?: string | ((row: Row, index: number) => string | number),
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

interface SortState {
  key: string;
  dir: "asc" | "desc";
}

function serializeComplexCell(raw: unknown): string {
  if (typeof raw === "bigint" || typeof raw === "symbol") {
    return raw.toString();
  }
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
    typeof raw === "string" ||
    typeof raw === "number" ||
    typeof raw === "boolean" ||
    raw === null ||
    raw === undefined
  ) {
    return raw;
  }
  return serializeComplexCell(raw);
}

function compareMissingScalars(a: CellScalar, b: CellScalar): number | null {
  const aMissing = a === null || a === undefined;
  const bMissing = b === null || b === undefined;
  if (!aMissing && !bMissing) return null;
  if (aMissing && bMissing) return 0;
  return aMissing ? 1 : -1;
}

function compareScalars(
  a: CellScalar,
  b: CellScalar,
  dir: "asc" | "desc",
): number {
  const missingOrder = compareMissingScalars(a, b);
  if (missingOrder !== null) return missingOrder;
  if (a === b) return 0;
  const factor = dir === "asc" ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") {
    return (a - b) * factor;
  }
  return (
    String(a).localeCompare(String(b), undefined, {
      numeric: true,
      sensitivity: "base",
    }) * factor
  );
}

function nextSortState(prev: SortState | null, key: string): SortState | null {
  if (!prev || prev.key !== key) return { key, dir: "asc" };
  if (prev.dir === "asc") return { key, dir: "desc" };
  return null;
}

function sortIndicator(
  sort: SortState | null,
  key: string,
): { glyph: string; ariaSort: "ascending" | "descending" | "none" } {
  if (!sort || sort.key !== key) return { glyph: "↕", ariaSort: "none" };
  return sort.dir === "asc"
    ? { glyph: "↑", ariaSort: "ascending" }
    : { glyph: "↓", ariaSort: "descending" };
}

function formatScalarText(value: CellScalar): string {
  if (value === null || value === undefined) return "";
  return String(value);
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
    const filtered =
      q.length === 0
        ? [...rows]
        : rows.filter((row) =>
            columns.some((col) =>
              formatScalarText(readRowValue(row, col))
                .toLowerCase()
                .includes(q),
            ),
          );
    if (!sort) return filtered;
    const sortCol = columns.find((c) => c.key === sort.key);
    if (!sortCol) return filtered;
    return filtered.toSorted((a, b) =>
      compareScalars(
        readRowValue(a, sortCol),
        readRowValue(b, sortCol),
        sort.dir,
      ),
    );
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
              const indicator = sortIndicator(sort, col.key);
              const alignStyle = col.align
                ? { textAlign: col.align }
                : undefined;
              return (
                <th
                  key={col.key}
                  scope="col"
                  style={alignStyle}
                  aria-sort={canSort ? indicator.ariaSort : undefined}
                >
                  {canSort ? (
                    <button
                      type="button"
                      className="pk-table-sort-btn"
                      onClick={() => setSort((p) => nextSortState(p, col.key))}
                    >
                      <span>{col.header}</span>
                      <span className="pk-table-sort-icon" aria-hidden="true">
                        {indicator.glyph}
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
                      : formatScalarText(readRowValue(row, col))}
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

function computeProgressMetrics(props: ProgressProps): {
  readonly safeMax: number;
  readonly clamped: number;
  readonly pct: number;
  readonly showValue: boolean;
  readonly ariaLabel: string | undefined;
} {
  const safeMax = props.max && props.max > 0 ? props.max : 100;
  const rawValue = Number.isFinite(props.value) ? props.value : 0;
  const clamped = Math.min(safeMax, Math.max(0, rawValue));
  return {
    safeMax,
    clamped,
    pct: Math.round((clamped / safeMax) * 100),
    showValue: props.showValue ?? Boolean(props.label),
    ariaLabel:
      props["aria-label"] ??
      (props["aria-labelledby"] ? undefined : props.label),
  };
}

export function Progress(props: ProgressProps): ReactElement {
  const { safeMax, clamped, pct, showValue, ariaLabel } =
    computeProgressMetrics(props);

  return (
    <div
      id={props.id}
      className={cx("pk-progress", props.className)}
      data-tone={props.tone ?? "accent"}
      style={props.style}
    >
      {(props.label || showValue) && (
        <div className="pk-progress-head">
          {props.label && (
            <span className="pk-progress-label">{props.label}</span>
          )}
          {showValue && <span className="pk-progress-val">{pct}%</span>}
        </div>
      )}
      <progress
        className="pk-progress-bar"
        value={clamped}
        max={safeMax}
        aria-label={ariaLabel}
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

export function Separator(props: SeparatorProps): ReactElement {
  const orientation = props.orientation ?? "horizontal";
  const decorative = props.decorative ?? false;
  return (
    <div
      role={decorative ? "none" : "separator"}
      aria-orientation={decorative ? undefined : orientation}
      data-orientation={orientation}
      className={cx("pk-separator", props.className)}
      style={props.style}
    />
  );
}

export type AlertTone = "default" | "accent" | "ok" | "warn" | "danger";

export interface AlertProps {
  id?: string;
  title?: string;
  tone?: AlertTone;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Alert(props: AlertProps): ReactElement {
  const tone = props.tone ?? "default";
  const role = tone === "danger" || tone === "warn" ? "alert" : "status";
  return (
    <div
      id={props.id}
      role={role}
      className={cx("pk-alert", props.className)}
      data-tone={tone}
      style={props.style}
    >
      {props.title && <div className="pk-alert-title">{props.title}</div>}
      <div className="pk-alert-body">{props.children}</div>
    </div>
  );
}
