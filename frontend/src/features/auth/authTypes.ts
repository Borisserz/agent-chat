export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: string;
  is_active: boolean;
  created_at: string;
};

export type AuthResponse = {
  expires_at: number;
  user: AuthUser;
};

export type AuthMode = "signin" | "signup";
