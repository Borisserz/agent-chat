/** Auth API client (mirrors backend/app/api/routers/auth.py). */

import type {
  AuthResponse,
  AuthUser,
  ProfileUpdateRequest,
  SigninRequest,
  SignupRequest,
} from "../types/auth";
import { apiJson, jsonInit } from "./client";

export const authApi = {
  me: () => apiJson<AuthUser>("/api/auth/me"),
  updateProfile: (payload: ProfileUpdateRequest) =>
    apiJson<AuthUser>("/api/auth/me", jsonInit("PATCH", payload)),
  signin: (payload: SigninRequest) =>
    apiJson<AuthResponse>("/api/auth/signin", jsonInit("POST", payload)),
  signup: (payload: SignupRequest) =>
    apiJson<AuthResponse>("/api/auth/signup", jsonInit("POST", payload)),
  signout: () => apiJson<{ ok: boolean }>("/api/auth/signout", { method: "POST" }),
  signoutAll: () =>
    apiJson<{ ok: boolean }>("/api/auth/signout-all", { method: "POST" }),
};
