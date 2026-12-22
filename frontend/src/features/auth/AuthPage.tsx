import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { authApi, systemApi } from "../../api/endpoints";
import { IconEye, IconEyeOff, IconLiberMark } from "../../shared/icons";
import type { AuthMode, AuthUser } from "./authTypes";
import styles from "./AuthPage.module.css";

type AuthPageProps = {
  onAuthenticated: (user: AuthUser) => void;
  initialNotice?: string | null;
};

export function AuthPage({ onAuthenticated, initialNotice }: AuthPageProps) {
  const [mode, setMode] = useState<AuthMode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signupEnabled, setSignupEnabled] = useState(true);

  const isSignup = mode === "signup" && signupEnabled;

  useEffect(() => {
    let cancelled = false;
    void systemApi
      .config()
      .then((config) => {
        if (!cancelled) setSignupEnabled(config.signup_enabled);
      })
      .catch(() => {
        if (!cancelled) setSignupEnabled(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const switchMode = () => {
    setMode((prev) => (prev === "signin" ? "signup" : "signin"));
    setError(null);
    setPassword("");
    setConfirmPassword("");
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const trimmedEmail = email.trim();
    const trimmedName = name.trim();

    if (!trimmedEmail || !password) {
      setError("Введите email и пароль");
      return;
    }

    if (isSignup) {
      if (!trimmedName) {
        setError("Введите ваше имя");
        return;
      }
      if (password.length < 8) {
        setError("Пароль должен содержать минимум 8 символов");
        return;
      }
      if (password !== confirmPassword) {
        setError("Пароли не совпадают");
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      const data = isSignup
        ? await authApi.signup({
            name: trimmedName,
            email: trimmedEmail,
            password,
          })
        : await authApi.signin({
            email: trimmedEmail,
            password,
          });
      onAuthenticated(data.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.detail);
      } else if (err instanceof Error && err.message) {
        setError(err.message);
      } else {
        setError("Не удалось выполнить вход. Проверьте подключение к серверу.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="auth-heading">
        <div className={styles.brand}>
          <div className={styles.logo}>
            <IconLiberMark size={28} />
          </div>
          <h1 id="auth-heading" className={styles.title}>
            {isSignup ? "Регистрация в Agent Chat" : "Вход в Agent Chat"}
          </h1>
          <p className={styles.subtitle}>
            {isSignup
              ? "Создайте учётную запись для работы с ассистентом"
              : "Войдите в рабочее пространство"}
          </p>
        </div>

        {initialNotice ? (
          <div className={styles.notice} role="status">
            {initialNotice}
          </div>
        ) : null}

        {error ? (
          <div className={styles.error} role="alert">
            {error}
          </div>
        ) : null}

        <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
          {isSignup ? (
            <div className={styles.field}>
              <label htmlFor="auth-name" className={styles.label}>
                Имя
              </label>
              <input
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                className={styles.input}
                placeholder="Иван Иванов"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
          ) : null}

          <div className={styles.field}>
            <label htmlFor="auth-email" className={styles.label}>
              Email
            </label>
            <input
              id="auth-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={styles.input}
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="auth-password" className={styles.label}>
              Пароль
            </label>
            <div className={styles.inputWrap}>
              <input
                id="auth-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete={isSignup ? "new-password" : "current-password"}
                className={`${styles.input} ${styles.inputWithBtn}`}
                placeholder={isSignup ? "Минимум 8 символов" : "Введите пароль"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className={styles.eyeBtn}
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                title={showPassword ? "Скрыть пароль" : "Показать пароль"}
              >
                {showPassword ? <IconEyeOff size={16} /> : <IconEye size={16} />}
              </button>
            </div>
          </div>

          {isSignup ? (
            <div className={styles.field}>
              <label htmlFor="auth-confirm-password" className={styles.label}>
                Подтверждение пароля
              </label>
              <input
                id="auth-confirm-password"
                name="confirmPassword"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                className={styles.input}
                placeholder="Повторите пароль"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
              />
            </div>
          ) : null}

          <button type="submit" className={styles.submitBtn} disabled={submitting}>
            {submitting
              ? "Подождите…"
              : isSignup
                ? "Создать аккаунт"
                : "Войти"}
          </button>
        </form>

        {signupEnabled ? (
          <div className={styles.switchRow}>
            {isSignup ? "Уже есть аккаунт? " : "Нет аккаунта? "}
            <button type="button" className={styles.switchBtn} onClick={switchMode}>
              {isSignup ? "Войти" : "Зарегистрироваться"}
            </button>
          </div>
        ) : null}
      </section>
    </main>
  );
}
