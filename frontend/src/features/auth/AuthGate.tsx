import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AUTH_EXPIRED_EVENT, authApi } from "../../api";
import { FEATURES } from "../../core/config";
import { ApiError } from "../../core/errors";
import type { AuthUser } from "../../types/auth";
import { AuthPage } from "./AuthPage";
import styles from "./AuthPage.module.css";

type AuthGateProps = {
  children: (ctx: {
    user: AuthUser | null;
    onSignOut?: () => void;
  }) => ReactNode;
};

export function AuthGate({ children }: AuthGateProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState<boolean>(FEATURES.enableAuth);
  const [notice, setNotice] = useState<string | null>(null);
  const signingOutRef = useRef(false);

  useEffect(() => {
    if (!FEATURES.enableAuth) {
      setChecking(false);
      return;
    }

    let cancelled = false;
    setChecking(true);

    authApi
      .me()
      .then((me) => {
        if (cancelled) return;
        setUser(me);
        setNotice(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setUser(null);
        if (err instanceof ApiError && err.status === 401) {
          setNotice(null);
        } else {
          setNotice("Сервер авторизации недоступен. Проверьте, запущен ли бэкенд.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setChecking(false);
        }
      });

    const onExpired = () => {
      setUser(null);
      setNotice("Сессия истекла. Войдите снова.");
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);

    return () => {
      cancelled = true;
      window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
    };
  }, []);

  const handleSignOut = useCallback(() => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    void authApi
      .signout()
      .catch(() => {})
      .finally(() => {
        signingOutRef.current = false;
        setUser(null);
        setNotice(null);
      });
  }, []);

  if (!FEATURES.enableAuth) {
    return <>{children({ user: null, onSignOut: undefined })}</>;
  }

  if (checking) {
    return (
      <div className={styles.loadingWrap} role="status">
        Проверяем сессию…
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPage
        initialNotice={notice}
        onAuthenticated={(authenticated) => {
          setNotice(null);
          setUser(authenticated);
        }}
      />
    );
  }

  return <>{children({ user, onSignOut: handleSignOut })}</>;
}
