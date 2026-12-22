/** Auth API client (mirrors backend/app/api/routers/auth.py). */

import type { AuthResponse, AuthUser } from "../features/auth/authTypes";
import { apiJson } from "./client";

export const authApi = {
  me: () => apiJson<AuthUser>("/api/auth/me"),
  signin: (payload: { email: string; password: string }) =>
    apiJson<AuthResponse>("/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  signup: (payload: { name: string; email: string; password: string }) =>
    apiJson<AuthResponse>("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  signout: () =>
    apiJson<{ ok: boolean }>("/api/auth/signout", {
      method: "POST",
    }),
};
