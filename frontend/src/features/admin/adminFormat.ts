/** Pure formatting and validation helpers specific to the Admin Panel. */

export const MAX_MODEL_CONTEXT_WINDOW = 2_000_000;

export function parseContext(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > MAX_MODEL_CONTEXT_WINDOW) return null;
  return value;
}

export function parseTemperature(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed.replace(",", "."));
  if (!Number.isFinite(value) || value < 0 || value > 2) return null;
  return Math.round(value * 100) / 100;
}

export function chatCountLabel(count: number): string {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return "чат";
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "чата";
  return "чатов";
}

export function localDateBoundaryIso(dateStr: string, endOfDay: boolean): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const local = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  if (Number.isNaN(local.getTime())) return undefined;
  return local.toISOString();
}
