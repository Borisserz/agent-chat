import { useEffect, useState, type FormEvent } from "react";
import { authApi, systemApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { IconBrandMark, IconEye, IconEyeOff } from "../../shared/ui/icons";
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
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<FieldErrorKey | null>(null);
  const [signupEnabled, setSignupEnabled] = useState<boolean | null>(null);

  const canSignup = signupEnabled === true;
  const isSignup = mode === "signup" && canSignup;

  useEffect(() => {
    setNotice(initialNotice ?? null);
  }, [initialNotice]);

  useEffect(() => {
    let cancelled = false;
    void systemApi
      .config()
      .then((config) => {
        if (cancelled) return;
        setSignupEnabled(config.signup_enabled);
        if (!config.signup_enabled) {
          setMode("signin");
        }
      })
      .catch(() => {
        if (!cancelled) setSignupEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
    setShowPassword(false);
    setShowConfirmPassword(false);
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
      <section className={styles.card} aria-labelledby="auth-heading">
        <div className={styles.brand}>
          <IconBrandMark size={30} className={styles.logoMark} />
          <h1 id="auth-heading" className={styles.title}>
            {isSignup ? "Регистрация в Agent Chat" : "Вход в Agent Chat"}
          </h1>
          <p className={styles.subtitle}>
            {isSignup
              ? "Создайте учётную запись для работы с ассистентом"
              : "Войдите в рабочее пространство"}
          </p>
        </div>

        {notice && !error ? (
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
                maxLength={NAME_MAX_LENGTH}
                aria-invalid={invalidField === "name"}
                className={styles.input}
                placeholder="Иван Иванов"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  clearFeedback();
                }}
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
              aria-invalid={invalidField === "email"}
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
                maxLength={PASSWORD_MAX_LENGTH}
                aria-invalid={invalidField === "password"}
                className={`${styles.input} ${styles.inputWithBtn}`}
                placeholder={isSignup ? "Минимум 8 символов" : "Введите пароль"}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  clearFeedback();
                }}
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
              <div className={styles.inputWrap}>
                <input
                  id="auth-confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? "text" : "password"}
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  aria-invalid={invalidField === "confirmPassword"}
                  className={`${styles.input} ${styles.inputWithBtn}`}
                  placeholder="Повторите пароль"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    clearFeedback();
                  }}
                  required
                />
                <button
                  type="button"
                  className={styles.eyeBtn}
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-label={
                    showConfirmPassword ? "Скрыть подтверждение пароля" : "Показать подтверждение пароля"
                  }
                  title={showConfirmPassword ? "Скрыть пароль" : "Показать пароль"}
                >
                  {showConfirmPassword ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                </button>
              </div>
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
