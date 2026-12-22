/** Auth API client (mirrors backend/app/api/routers/auth.py). */

import type { AuthResponse, AuthUser } from "../types/auth";
import { apiJson, jsonInit } from "./client";

export const authApi = {
  me: () => apiJson<AuthUser>("/api/auth/me"),
  signin: (payload: { email: string; password: string }) =>
    apiJson<AuthResponse>("/api/auth/signin", jsonInit("POST", payload)),
  signup: (payload: { name: string; email: string; password: string }) =>
    apiJson<AuthResponse>("/api/auth/signup", jsonInit("POST", payload)),
  signout: () => apiJson<{ ok: boolean }>("/api/auth/signout", { method: "POST" }),
};
