/** Pure client-side table sorting helpers (smart numeric + RU/EN locale compare). */

import { htmlToPlainText } from "./parser";

export type SortDirection = "ascending" | "descending";

export type TableSortState = {
  column: number;
  direction: SortDirection;
} | null;

const EMPTY_CELL_RE = /^(?:|[-—–]|n\/?a)$/i;
const SPACE_GROUP_NUM_RE = /^(?:[$€£₽¥]\s*)?([+-−]?(?:\d{1,3}(?:[\s\u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?)\s*(?:%|[$€£₽¥])?$/;
const COMMA_GROUP_NUM_RE = /^(?:[$€£₽¥]\s*)?([+-−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)\s*(?:%|[$€£₽¥])?$/;
const DOT_GROUP_NUM_RE = /^(?:[$€£₽¥]\s*)?([+-−]?\d{1,3}(?:\.\d{3})+(?:,\d+)?)\s*(?:%|[$€£₽¥])?$/;

const textCollator = new Intl.Collator(["ru", "en"], {
  numeric: true,
  sensitivity: "base",
});

/** Cycle column sort state: none -> ascending -> descending -> none. */
export function nextTableSort(current: TableSortState, column: number): TableSortState {
  if (!current || current.column !== column) {
    return { column, direction: "ascending" };
  }
  if (current.direction === "ascending") {
    return { column, direction: "descending" };
  }
  return null;
}

/** Parse a table cell's plain text into a finite number when it represents a numeric value. */
export function parseNumericCell(plain: string): number | null {
  const trimmed = plain.trim();
  if (!trimmed || EMPTY_CELL_RE.test(trimmed)) return null;

  let normalized: string | null = null;
  let match = COMMA_GROUP_NUM_RE.exec(trimmed);
  if (match) {
    normalized = match[1].replace(/,/g, "");
  } else if ((match = DOT_GROUP_NUM_RE.exec(trimmed))) {
    normalized = match[1].replace(/\./g, "").replace(",", ".");
  } else if ((match = SPACE_GROUP_NUM_RE.exec(trimmed))) {
    normalized = match[1].replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
  }

  if (normalized === null) return null;
  const value = Number(normalized.replace("−", "-"));
  return Number.isFinite(value) ? value : null;
}

export type SortedRowEntry = {
  row: string[];
  originalIdx: number;
};

/** Return rows paired with original indices, stably sorted by the active column. */
export function sortTableRows(rows: string[][], sort: TableSortState): SortedRowEntry[] {
  const entries: SortedRowEntry[] = rows.map((row, originalIdx) => ({ row, originalIdx }));
  if (!sort || rows.length <= 1) return entries;

  const col = sort.column;
  const dir = sort.direction === "ascending" ? 1 : -1;

  const keyed = entries.map((entry) => {
    const plain = htmlToPlainText(entry.row[col] ?? "").trim();
    const empty = EMPTY_CELL_RE.test(plain);
    const num = empty ? null : parseNumericCell(plain);
    return { entry, plain, empty, num };
  });

  let nonEmptyCount = 0;
  let allNumeric = true;
  for (const item of keyed) {
    if (item.empty) continue;
    nonEmptyCount += 1;
    if (item.num === null) {
      allNumeric = false;
      break;
    }
  }
  const useNumeric = nonEmptyCount > 0 && allNumeric;

  keyed.sort((a, b) => {
    if (a.empty && b.empty) return a.entry.originalIdx - b.entry.originalIdx;
    if (a.empty) return 1;
    if (b.empty) return -1;

    const cmp = useNumeric
      ? (a.num as number) - (b.num as number)
      : textCollator.compare(a.plain, b.plain);
    if (cmp !== 0) return cmp * dir;
    return a.entry.originalIdx - b.entry.originalIdx;
  });

  return keyed.map((item) => item.entry);
}
