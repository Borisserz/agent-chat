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
    onUserUpdated?: (user: AuthUser) => void;
  }) => ReactNode;
};

export function AuthGate({ children }: AuthGateProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState<boolean>(FEATURES.enableAuth);
  const [notice, setNotice] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState(false);
  const signingOutRef = useRef(false);
  const requestIdRef = useRef(0);

  const checkSession = useCallback(() => {
    if (!FEATURES.enableAuth) {
      setChecking(false);
      return;
    }

    const requestId = ++requestIdRef.current;
    setChecking(true);
    setSessionError(false);

    const finish = () => {
      if (requestId === requestIdRef.current) {
        setChecking(false);
      }
    };

    const acceptUser = (me: AuthUser) => {
      if (requestId !== requestIdRef.current) return;
      setUser(me);
      setNotice(null);
      finish();
    };

    const rejectSession = (err: unknown) => {
      if (requestId !== requestIdRef.current) return;
      setUser(null);
      if (err instanceof ApiError && err.status === 401) {
        setNotice(null);
      } else {
        setSessionError(true);
        setNotice("Сервер авторизации недоступен. Проверьте, запущен ли бэкенд.");
      }
      finish();
    };

    authApi
      .me()
      .then(acceptUser)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          rejectSession(err);
          return;
        }
        window.setTimeout(() => {
          if (requestId !== requestIdRef.current) return;
          void authApi.me().then(acceptUser).catch(rejectSession);
        }, 800);
      });
  }, []);

  useEffect(() => {
    checkSession();

    if (!FEATURES.enableAuth) {
      return;
    }

    const onExpired = (event: Event) => {
      if (signingOutRef.current) return;
      const detail = (event as CustomEvent<{ silent?: boolean; notice?: string | null }>).detail;
      setUser(null);
      setSessionError(false);
      if (detail?.silent) {
        setNotice(detail.notice ?? null);
      } else {
        setNotice(detail?.notice ?? "Сессия истекла. Войдите снова.");
      }
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);

    return () => {
      requestIdRef.current += 1;
      window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
    };
  }, [checkSession]);

  const handleSignOut = useCallback(() => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    void authApi
      .signout()
      .catch(() => {})
      .finally(() => {
        signingOutRef.current = false;
        setUser(null);
        setSessionError(false);
        setNotice(null);
      });
  }, []);

  if (!FEATURES.enableAuth) {
    return <>{children({ user: null, onSignOut: undefined, onUserUpdated: undefined })}</>;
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
        onRetrySession={sessionError ? checkSession : undefined}
        onAuthenticated={(authenticated) => {
          setNotice(null);
          setSessionError(false);
          setUser(authenticated);
        }}
      />
    );
  }

  return <>{children({ user, onSignOut: handleSignOut, onUserUpdated: setUser })}</>;
}
