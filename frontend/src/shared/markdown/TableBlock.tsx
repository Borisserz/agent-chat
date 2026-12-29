/** Zero-remount Markdown table renderer with per-row memoization, sorting, and smooth streaming rows. */

import { memo, useCallback, useMemo, useRef, useState } from "react";
import { sanitizeDocumentHtml, sanitizeHtml } from "../../core/sanitize";
import { CopyButton } from "../ui/CopyButton";
import { tableDataToTsv, type ParsedTableData } from "./parser";
import {
  nextTableSort,
  sortTableRows,
  type SortDirection,
  type TableSortState,
} from "./tableSort";

function alignClassName(align: "left" | "center" | "right" | null): string | undefined {
  if (align === "center") return "is-align-center";
  if (align === "right") return "is-align-right";
  return undefined;
}

function sanitizeCell(html: string, allowDocumentImages: boolean, documentId?: string): string {
  return allowDocumentImages ? sanitizeDocumentHtml(html, documentId) : sanitizeHtml(html);
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameAlignArray(
  a: Array<"left" | "center" | "right" | null>,
  b: Array<"left" | "center" | "right" | null>,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function SortIndicator({ direction }: { direction: SortDirection | null }) {
  return (
    <span
      className={`msg-table-sort-ind${direction ? ` is-${direction}` : ""}`}
      aria-hidden="true"
    >
      <svg width={11} height={11} viewBox="0 0 12 12" fill="none">
        <path
          d="M6 2.25v7.5M3.25 5 6 2.25 8.75 5"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

type HeaderProps = {
  headers: string[];
  align: Array<"left" | "center" | "right" | null>;
  sortable: boolean;
  sortColumn: number | null;
  sortDirection: SortDirection | null;
  onSort: (column: number) => void;
  allowDocumentImages: boolean;
  documentId?: string;
};

const TableHeader = memo(
  function TableHeader({
    headers,
    align,
    sortable,
    sortColumn,
    sortDirection,
    onSort,
    allowDocumentImages,
    documentId,
  }: HeaderProps) {
    const safeHeaders = useMemo(
      () => headers.map((cell) => sanitizeCell(cell, allowDocumentImages, documentId)),
      [headers, allowDocumentImages, documentId],
    );
    return (
      <thead>
        <tr>
          {safeHeaders.map((html, idx) => {
            const isActive = sortable && sortColumn === idx;
            const ariaSort = sortable ? (isActive && sortDirection ? sortDirection : "none") : undefined;
            const cls = alignClassName(align[idx] ?? null);
            if (!sortable) {
              return (
                <th
                  key={idx}
                  className={cls}
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              );
            }
            return (
              <th
                key={idx}
                className={cls ? `${cls} is-sortable` : "is-sortable"}
                aria-sort={ariaSort}
              >
                <button
                  type="button"
                  className={`msg-table-sort-btn${isActive ? " is-sorted" : ""}`}
                  onClick={() => onSort(idx)}
                >
                  <span
                    className="msg-table-sort-label"
                    dangerouslySetInnerHTML={{ __html: html }}
                  />
                  <SortIndicator direction={isActive ? sortDirection : null} />
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
    );
  },
  (prev, next) =>
    prev.sortable === next.sortable &&
    prev.sortColumn === next.sortColumn &&
    prev.sortDirection === next.sortDirection &&
    prev.onSort === next.onSort &&
    prev.allowDocumentImages === next.allowDocumentImages &&
    prev.documentId === next.documentId &&
    sameStringArray(prev.headers, next.headers) &&
    sameAlignArray(prev.align, next.align),
);

type RowProps = {
  row: string[];
  align: Array<"left" | "center" | "right" | null>;
  isNew: boolean;
  allowDocumentImages: boolean;
  documentId?: string;
};

const TableRow = memo(
  function TableRow({ row, align, isNew, allowDocumentImages, documentId }: RowProps) {
    const safeCells = useMemo(
      () => row.map((cell) => sanitizeCell(cell, allowDocumentImages, documentId)),
      [row, allowDocumentImages, documentId],
    );
    return (
      <tr className={isNew ? "is-new-row" : undefined}>
        {safeCells.map((html, idx) => (
          <td
            key={idx}
            className={alignClassName(align[idx] ?? null)}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ))}
      </tr>
    );
  },
  (prev, next) =>
    prev.isNew === next.isNew &&
    prev.allowDocumentImages === next.allowDocumentImages &&
    prev.documentId === next.documentId &&
    sameStringArray(prev.row, next.row) &&
    sameAlignArray(prev.align, next.align),
);

type Props = {
  table: ParsedTableData;
  streaming: boolean;
  allowDocumentImages: boolean;
  documentId?: string;
  onCopied?: () => void;
};

export const TableBlock = memo(function TableBlock({
  table,
  streaming,
  allowDocumentImages,
  documentId,
  onCopied,
}: Props) {
  const initialRowCountRef = useRef(table.rows.length);
  const [sort, setSort] = useState<TableSortState>(null);

  const sortable = !table.incomplete && table.rows.length > 1;
  const activeSort =
    sortable && sort && sort.column < table.headers.length ? sort : null;

  const handleSort = useCallback((column: number) => {
    setSort((prev) => nextTableSort(prev, column));
  }, []);

  const sortedEntries = useMemo(
    () => sortTableRows(table.rows, activeSort),
    [table.rows, activeSort],
  );

  const tsvText = useMemo(() => (table.incomplete ? "" : tableDataToTsv(table)), [table]);

  return (
    <div className="msg-table-card">
      <div className={`msg-table-wrap${table.incomplete ? " is-streaming-table" : ""}`}>
        <table className="msg-table">
          <TableHeader
            headers={table.headers}
            align={table.align}
            sortable={sortable}
            sortColumn={activeSort ? activeSort.column : null}
            sortDirection={activeSort ? activeSort.direction : null}
            onSort={handleSort}
            allowDocumentImages={allowDocumentImages}
            documentId={documentId}
          />
          <tbody>
            {sortedEntries.map(({ row, originalIdx }) => (
              <TableRow
                key={originalIdx}
                row={row}
                align={table.align}
                isNew={streaming && !activeSort && originalIdx >= initialRowCountRef.current}
                allowDocumentImages={allowDocumentImages}
                documentId={documentId}
              />
            ))}
          </tbody>
        </table>
      </div>
      {!table.incomplete && tsvText ? (
        <div className="md-block-copy">
          <CopyButton
            text={tsvText}
            label="Копировать"
            copiedLabel="Скопировано"
            title="Копировать таблицу для Excel"
            revealLabel
            className="md-block-copy-btn"
            onCopied={onCopied}
          />
        </div>
      ) : null}
    </div>
  );
});
