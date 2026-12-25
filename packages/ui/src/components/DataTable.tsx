/**
 * Zero-dependency Table and sortable/searchable DataTable primitives for @/ui.
 */
import type {
  CSSProperties,
  ReactElement,
  ReactNode,
  TableHTMLAttributes,
} from "react";
import { useId, useMemo, useState } from "react";
import { cx } from "./classNames.ts";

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
