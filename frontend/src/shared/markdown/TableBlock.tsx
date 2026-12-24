/** Zero-remount Markdown table renderer with per-row memoization and smooth streaming rows. */

import { memo, useMemo, useRef } from "react";
import { sanitizeDocumentHtml, sanitizeHtml } from "../../core/sanitize";
import { CopyButton } from "../ui/CopyButton";
import { tableDataToTsv, type ParsedTableData } from "./parser";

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

type HeaderProps = {
  headers: string[];
  align: Array<"left" | "center" | "right" | null>;
  allowDocumentImages: boolean;
  documentId?: string;
};

const TableHeader = memo(
  function TableHeader({ headers, align, allowDocumentImages, documentId }: HeaderProps) {
    const safeHeaders = useMemo(
      () => headers.map((cell) => sanitizeCell(cell, allowDocumentImages, documentId)),
      [headers, allowDocumentImages, documentId],
    );
    return (
      <thead>
        <tr>
          {safeHeaders.map((html, idx) => (
            <th
              key={idx}
              className={alignClassName(align[idx] ?? null)}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ))}
        </tr>
      </thead>
    );
  },
  (prev, next) =>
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
  const tsvText = useMemo(() => (table.incomplete ? "" : tableDataToTsv(table)), [table]);

  return (
    <div className="msg-table-card">
      <div className={`msg-table-wrap${table.incomplete ? " is-streaming-table" : ""}`}>
        <table className="msg-table">
          <TableHeader
            headers={table.headers}
            align={table.align}
            allowDocumentImages={allowDocumentImages}
            documentId={documentId}
          />
          <tbody>
            {table.rows.map((row, rowIdx) => (
              <TableRow
                key={rowIdx}
                row={row}
                align={table.align}
                isNew={streaming && rowIdx >= initialRowCountRef.current}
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
