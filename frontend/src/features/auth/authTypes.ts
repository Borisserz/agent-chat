export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: string;
  is_active: boolean;
  created_at: string;
};

export type AuthResponse = {
  access_token: string;
  token_type: "bearer";
  expires_at: number;
  user: AuthUser;
};

export type AuthMode = "signin" | "signup";
