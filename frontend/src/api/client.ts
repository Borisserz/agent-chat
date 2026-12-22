/** Centralized HTTP client with base URL and cookie credentials. */

import { FEATURES } from "../config/features";

export class ApiError extends Error {
  status: number;
  detail: string;
  payload: unknown;

  constructor(status: number, detail: string, payload?: unknown) {
    super(detail || `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail || `HTTP ${status}`;
    this.payload = payload;
  }
}

export function apiUrl(path: string): string {
  if (!path) return FEATURES.apiBaseUrl || "/";
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return FEATURES.apiBaseUrl ? `${FEATURES.apiBaseUrl}${normalized}` : normalized;
}

export const AUTH_EXPIRED_EVENT = "agent-chat:unauthorized";

export async function apiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetch(apiUrl(path), {
    ...init,
    credentials: init.credentials ?? "include",
  });
  if (
    response.status === 401 &&
    !path.includes("/api/auth/signin") &&
    !path.includes("/api/auth/signup") &&
    !path.includes("/api/auth/me")
  ) {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
  return response;
}

function formatErrorDetail(raw: unknown, fallback: string): string {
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

export async function apiJson<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await apiFetch(path, init);
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const fallback = res.statusText || `HTTP ${res.status}`;
    const rawDetail =
      payload && typeof payload === "object" && "detail" in payload
        ? (payload as { detail?: unknown }).detail
        : null;
    throw new ApiError(res.status, formatErrorDetail(rawDetail, fallback), payload);
  }
  return payload as T;
}

export async function apiStream(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const res = await apiFetch(path, init);
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const fallback = res.statusText || `HTTP ${res.status}`;
    const rawDetail =
      payload && typeof payload === "object" && "detail" in payload
        ? (payload as { detail?: unknown }).detail
        : null;
    throw new ApiError(res.status, formatErrorDetail(rawDetail, fallback), payload);
  }
  return res;
}
