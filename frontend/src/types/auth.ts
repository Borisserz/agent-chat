/** Auth domain types (mirrors backend/app/schemas/auth.py). */

export type AuthMode = "signin" | "signup";

export type SigninRequest = {
  email: string;
  password: string;
};

export type SignupRequest = {
  name: string;
  email: string;
  password: string;
};

export type ProfileUpdateRequest = {
  name?: string;
  system_prompt?: string;
};

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: string;
  is_active: boolean;
  created_at: string;
  system_prompt?: string;
};

export type AuthResponse = {
  expires_at: number;
  user: AuthUser;
};
