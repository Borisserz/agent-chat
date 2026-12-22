/** Centralized HTTP client with base URL, cookie credentials, and error mapping. */

import { FEATURES } from "../core/config";
import { ApiError, formatErrorDetail } from "../core/errors";

export const AUTH_EXPIRED_EVENT = "agent-chat:unauthorized";

function apiUrl(path: string): string {
  if (!path) return FEATURES.apiBaseUrl || "/";
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return FEATURES.apiBaseUrl ? `${FEATURES.apiBaseUrl}${normalized}` : normalized;
}

export function jsonInit(
  method: "POST" | "PATCH" | "PUT",
  body?: unknown,
  signal?: AbortSignal,
): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  };
}

function toApiError(res: Response, payload: unknown): ApiError {
  const fallback = res.statusText || `HTTP ${res.status}`;
  const rawDetail =
    payload && typeof payload === "object" && "detail" in payload
      ? (payload as { detail?: unknown }).detail
      : null;
  return new ApiError(res.status, formatErrorDetail(rawDetail, fallback), payload);
}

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
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    }
  }
  return response;
}

export async function apiJson<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await apiFetch(path, init);
  if (res.status === 204) {
    return undefined as T;
  }
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    throw toApiError(res, payload);
  }
  return payload as T;
}

export async function apiVoid(
  path: string,
  init: RequestInit = {},
): Promise<void> {
  const res = await apiFetch(path, init);
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw toApiError(res, payload);
  }
}

export async function apiStream(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const res = await apiFetch(path, init);
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw toApiError(res, payload);
  }
  return res;
}
