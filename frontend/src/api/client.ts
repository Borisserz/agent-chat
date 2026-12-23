/** Centralized HTTP client with base URL, cookie credentials, and error mapping. */

import { FEATURES } from "../core/config";
import { ApiError, formatErrorDetail } from "../core/errors";

export const AUTH_EXPIRED_EVENT = "agent-chat:unauthorized";

const AUTH_EXPIRED_EXCLUDED = new Set([
  "/api/auth/signin",
  "/api/auth/signup",
  "/api/auth/me",
  "/api/auth/signout",
  "/api/auth/signout-all",
]);

export function apiUrl(path: string): string {
  if (!path) return FEATURES.apiBaseUrl || "/";
  if (/^https?:\/\//i.test(path) || path.startsWith("//")) {
    throw new Error(`Refusing cross-origin API request to absolute URL: ${path}`);
  }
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

const HTTP_ERROR_FALLBACKS_RU: Record<number, string> = {
  413: "Файл слишком большой для загрузки.",
  429: "Слишком много запросов. Повторите чуть позже.",
  502: "Сервер временно недоступен. Повторите позже.",
  504: "Сервер не успел ответить. Повторите позже.",
};

function toApiError(res: Response, payload: unknown): ApiError {
  const fallback = HTTP_ERROR_FALLBACKS_RU[res.status] ?? (res.statusText || `HTTP ${res.status}`);
  const rawDetail =
    payload && typeof payload === "object" && "detail" in payload
      ? (payload as { detail?: unknown }).detail
      : null;
  const rawCode =
    payload && typeof payload === "object" && "error_code" in payload
      ? (payload as { error_code?: unknown }).error_code
      : null;
  const errorCode = typeof rawCode === "string" && rawCode.trim() ? rawCode.trim() : undefined;
  return new ApiError(res.status, formatErrorDetail(rawDetail, fallback), payload, errorCode);
}

export async function apiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetch(apiUrl(path), {
    ...init,
    credentials: init.credentials ?? "include",
  });
  const pathname = (path.startsWith("/") ? path : `/${path}`).split(/[?#]/, 1)[0];
  if (response.status === 401 && !AUTH_EXPIRED_EXCLUDED.has(pathname)) {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    }
  }
  return response;
}

async function apiChecked(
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

export async function apiJson<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await apiChecked(path, init);
  if (res.status === 204) {
    return undefined as T;
  }
  try {
    return (await res.json()) as T;
  } catch (cause) {
    throw new ApiError(
      res.status,
      "Некорректный JSON-ответ от сервера.",
      cause,
      "invalid_json",
    );
  }
}

export async function apiUpload<T = unknown>(
  path: string,
  formData: FormData,
  signal?: AbortSignal,
): Promise<T> {
  // Never set Content-Type manually so fetch attaches the multipart boundary.
  const res = await apiChecked(path, {
    method: "POST",
    body: formData,
    ...(signal ? { signal } : {}),
  });
  return (await res.json()) as T;
}

export async function apiStream(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return apiChecked(path, init);
}

export async function apiStreamOrNoContent(
  path: string,
  init: RequestInit = {},
): Promise<Response | null> {
  const res = await apiChecked(path, init);
  return res.status === 204 ? null : res;
}
