/** Centralized API error model and error formatting helpers. */

export class ApiError extends Error {
  status: number;
  detail: string;
  payload: unknown;
  errorCode?: string;

  constructor(status: number, detail: string, payload?: unknown, errorCode?: string) {
    super(detail || `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail || `HTTP ${status}`;
    this.payload = payload;
    this.errorCode = errorCode;
  }
}

export function formatErrorDetail(raw: unknown, fallback: string): string {
  if (typeof raw === "string" && raw.trim()) {
    return raw;
  }
  if (Array.isArray(raw)) {
    const messages = raw
      .map((item) => {
        if (typeof item === "string" && item.trim()) return item.trim();
        if (item && typeof item === "object" && "msg" in item) {
          const msg = (item as { msg?: unknown }).msg;
          if (typeof msg === "string" && msg.trim()) return msg.trim();
        }
        return "";
      })
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  return fallback;
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}
