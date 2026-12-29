import { useEffect, useState, type FormEvent } from "react";
import { authApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { useAppConfig } from "../../shared/providers/AppConfigProvider";
import { Button } from "../../shared/ui/Button";
import { IconBrandMark } from "../../shared/ui/icons";
import { Input, PasswordInput } from "../../shared/ui/Input";
import { ThemePullCord } from "../../shared/theme-cord";
import { WinterGarland, WinterSnowCanvas } from "../../shared/winter";
import type { AuthMode, AuthUser } from "../../types/auth";
import styles from "./AuthPage.module.css";

type AuthPageProps = {
  onAuthenticated: (user: AuthUser) => void;
  initialNotice?: string | null;
  onRetrySession?: () => void;
};

type FieldErrorKey = "name" | "email" | "password" | "confirmPassword";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_MAX_LENGTH = 120;
const PASSWORD_MAX_LENGTH = 128;

export function AuthPage({ onAuthenticated, initialNotice, onRetrySession }: AuthPageProps) {
  const [mode, setMode] = useState<AuthMode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<FieldErrorKey | null>(null);
  const { config, loaded } = useAppConfig();

  const canSignup = loaded && config.signup_enabled;
  const isSignup = mode === "signup" && canSignup;

  useEffect(() => {
    setNotice(initialNotice ?? null);
  }, [initialNotice]);

  useEffect(() => {
    if (loaded && !config.signup_enabled) {
      setMode("signin");
    }
  }, [loaded, config.signup_enabled]);

  const clearFeedback = () => {
    if (error) setError(null);
    if (invalidField) setInvalidField(null);
    if (notice && !onRetrySession) setNotice(null);
  };

  const switchMode = () => {
    setMode((prev) => (prev === "signin" ? "signup" : "signin"));
    setError(null);
    setInvalidField(null);
    setNotice(null);
    setPassword("");
    setConfirmPassword("");
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const trimmedEmail = email.trim();
    const trimmedName = name.trim();

    if (isSignup && !trimmedName) {
      setInvalidField("name");
      setError("Введите ваше имя");
      return;
    }

    if (!trimmedEmail || !EMAIL_RE.test(trimmedEmail)) {
      setInvalidField("email");
      setError("Введите корректный email");
      return;
    }

    if (!password) {
      setInvalidField("password");
      setError("Введите пароль");
      return;
    }

    if (isSignup) {
      if (password.length < 8) {
        setInvalidField("password");
        setError("Пароль должен содержать минимум 8 символов");
        return;
      }
      if (password !== confirmPassword) {
        setInvalidField("confirmPassword");
        setError("Пароли не совпадают");
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    setInvalidField(null);
    if (!onRetrySession) setNotice(null);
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
      setError(
        getErrorMessage(err, "Не удалось выполнить вход. Проверьте подключение к серверу."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className={styles.page}>
      <div className={styles.authGrid} aria-hidden="true" />
      <WinterSnowCanvas scope="auth" />
      <WinterGarland placement="auth" />
      <ThemePullCord placement="auth" />
      <section className={styles.card} aria-labelledby="auth-heading">
        <div className={styles.brand}>
          <IconBrandMark size={30} className={styles.logoMark} />
          <div key={isSignup ? "signup" : "signin"} className={styles.modeCopy}>
            <h1 id="auth-heading" className={styles.title}>
              {isSignup ? "Регистрация в Agent Chat" : "Вход в Agent Chat"}
            </h1>
            <p className={styles.subtitle}>
              {isSignup
                ? "Создайте учётную запись для работы с ассистентом"
                : "Войдите в рабочее пространство"}
            </p>
          </div>
        </div>

        {notice && (!error || Boolean(onRetrySession)) ? (
          <div className={styles.notice} role="status">
            <span>{notice}</span>
            {onRetrySession ? (
              <button type="button" className={styles.retryBtn} onClick={onRetrySession}>
                Повторить проверку
              </button>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div key={error} id="auth-error" className={styles.error} role="alert">
            {error}
          </div>
        ) : null}

        <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div
            className={`${styles.collapse}${isSignup ? ` ${styles.collapseOpen}` : ""}`}
            aria-hidden={!isSignup}
            inert={!isSignup}
          >
            <div className={styles.collapseInnerTop}>
              <div className={styles.field}>
                <label htmlFor="auth-name" className={styles.label}>
                  Имя
                </label>
                <Input
                  id="auth-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  maxLength={NAME_MAX_LENGTH}
                  tabIndex={isSignup ? undefined : -1}
                  disabled={!isSignup}
                  aria-invalid={isSignup && invalidField === "name"}
                  aria-describedby={
                    isSignup && error && invalidField === "name" ? "auth-error" : undefined
                  }
                  className={styles.input}
                  placeholder="Иван Иванов"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    clearFeedback();
                  }}
                  required={isSignup}
                />
              </div>
            </div>
          </div>

          <div className={styles.field}>
            <label htmlFor="auth-email" className={styles.label}>
              Email
            </label>
            <Input
              id="auth-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={invalidField === "email"}
              aria-describedby={error && invalidField === "email" ? "auth-error" : undefined}
              className={styles.input}
              placeholder="name@example.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clearFeedback();
              }}
              required
            />
          </div>

          <div className={`${styles.field} ${styles.fieldSpaced}`}>
            <label htmlFor="auth-password" className={styles.label}>
              Пароль
            </label>
            <PasswordInput
              key={`password-${mode}`}
              id="auth-password"
              name="password"
              autoComplete={isSignup ? "new-password" : "current-password"}
              maxLength={PASSWORD_MAX_LENGTH}
              aria-invalid={invalidField === "password"}
              aria-describedby={error && invalidField === "password" ? "auth-error" : undefined}
              className={styles.input}
              placeholder={isSignup ? "Минимум 8 символов" : "Введите пароль"}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                clearFeedback();
              }}
              required
            />
          </div>

          <div
            className={`${styles.collapse}${isSignup ? ` ${styles.collapseOpen}` : ""}`}
            aria-hidden={!isSignup}
            inert={!isSignup}
          >
            <div className={styles.collapseInnerBottom}>
              <div className={styles.field}>
                <label htmlFor="auth-confirm-password" className={styles.label}>
                  Подтверждение пароля
                </label>
                <PasswordInput
                  key={`confirm-${mode}`}
                  id="auth-confirm-password"
                  name="confirmPassword"
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  tabIndex={isSignup ? undefined : -1}
                  disabled={!isSignup}
                  aria-invalid={isSignup && invalidField === "confirmPassword"}
                  aria-describedby={
                    isSignup && error && invalidField === "confirmPassword"
                      ? "auth-error"
                      : undefined
                  }
                  className={styles.input}
                  placeholder="Повторите пароль"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    clearFeedback();
                  }}
                  required={isSignup}
                />
              </div>
            </div>
          </div>

          <Button
            type="submit"
            variant="primary"
            className={`ui-btn-full ${styles.submitBtn}`}
            disabled={submitting}
            aria-busy={submitting || undefined}
          >
            <span className={styles.submitInner}>
              <span
                className={`${styles.spinner}${submitting ? ` ${styles.spinnerVisible}` : ""}`}
                aria-hidden="true"
              />
              <span>{isSignup ? "Создать аккаунт" : "Войти"}</span>
            </span>
            {submitting ? <span className={styles.srOnly}>Подождите…</span> : null}
          </Button>
        </form>

        {canSignup ? (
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
