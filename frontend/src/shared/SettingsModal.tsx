/** Agent Chat settings modal — current account + live backend/DB status. */

import { useEffect, useId, useRef, useState } from "react";
import type { HealthSnapshot } from "../domain/chatTypes";
import type { AuthUser } from "../features/auth/authTypes";
import {
  readThemePreference,
  saveThemePreference,
  type ThemePreference,
} from "./theme";
import { useFocusTrap } from "./useFocusTrap";

type Props = {
  open: boolean;
  onClose: () => void;
  currentUser: AuthUser | null;
  health: HealthSnapshot | null;
  healthError: boolean;
  healthChecking: boolean;
  onRefreshHealth: () => void;
};

export function SettingsModal({
  open,
  onClose,
  currentUser,
  health,
  healthError,
  healthChecking,
  onRefreshHealth,
}: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference());
  useFocusTrap(dialogRef, { active: open });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  const apiStatus = healthChecking && !health
    ? "amber"
    : health?.ok
      ? "green"
      : healthError
        ? "red"
        : "amber";

  const dbStatus = healthChecking && !health
    ? "amber"
    : health?.db === "ok"
      ? "green"
      : healthError
        ? "red"
        : "amber";

  const probes = [
    {
      id: "api",
      label: "API сервер",
      status: apiStatus,
      hint:
        apiStatus === "green"
          ? null
          : healthError
            ? "Сервер недоступен"
            : "Проверяю…",
    },
    {
      id: "db",
      label: "База данных PostgreSQL",
      status: dbStatus,
      hint:
        dbStatus === "green"
          ? null
          : healthError
            ? "Нет ответа от /api/health"
            : "Проверяю…",
    },
  ] as const;

  return (
    <div
      ref={dialogRef}
      className="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="settings-modal-sheet">
        <header className="settings-modal-head">
          <div>
            <p className="settings-modal-eyebrow">Agent Chat</p>
            <h2 id={titleId} className="settings-modal-title">
              Настройки
            </h2>
          </div>
          <button
            type="button"
            className="settings-modal-x"
            onClick={onClose}
            aria-label="Закрыть"
          >
            ×
          </button>
        </header>

        <div className="settings-modal-body">
          {currentUser ? (
            <section className="settings-block" aria-labelledby="set-account">
              <h3 className="settings-block-title" id="set-account">
                Аккаунт
              </h3>
              <dl className="settings-account-list">
                <div className="settings-account-row">
                  <dt>Имя</dt>
                  <dd>{currentUser.name}</dd>
                </div>
                <div className="settings-account-row">
                  <dt>Email</dt>
                  <dd>{currentUser.email}</dd>
                </div>
                <div className="settings-account-row">
                  <dt>Роль</dt>
                  <dd className="settings-account-role">{currentUser.role}</dd>
                </div>
              </dl>
            </section>
          ) : null}

          <section className="settings-block" aria-labelledby="set-theme">
            <h3 className="settings-block-title" id="set-theme">
              Тема
            </h3>
            <div className="settings-theme-row" role="radiogroup" aria-label="Тема оформления">
              {(
                [
                  ["light", "Светлая"],
                  ["dark", "Тёмная"],
                  ["system", "Система"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={theme === id}
                  className={`settings-theme-btn${theme === id ? " is-active" : ""}`}
                  onClick={() => setTheme(saveThemePreference(id))}
                >
                  {label}
                </button>
              ))}
            </div>
          </section>

          <section
            className="settings-block settings-health"
            aria-labelledby="set-health"
          >
            <div className="settings-health-head">
              <h3 className="settings-block-title" id="set-health">
                Состояние сервисов
              </h3>
              <button
                type="button"
                className="settings-refresh-btn"
                onClick={onRefreshHealth}
                disabled={healthChecking}
              >
                {healthChecking ? "Проверяю…" : "Обновить"}
              </button>
            </div>
            <ul className="desk-health-list">
              {probes.map((p) => (
                <li key={p.id} className="desk-health-row">
                  <span
                    className={`desk-health-dot is-${p.status}`}
                    aria-hidden
                  />
                  <span className="desk-health-label">{p.label}</span>
                  <span className={`desk-health-val is-${p.status}`}>
                    {p.status === "green"
                      ? "готово"
                      : p.status === "amber"
                        ? "проверка"
                        : "нет"}
                  </span>
                  {p.hint ? (
                    <span className="desk-health-hint">{p.hint}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <footer className="settings-modal-foot">
          <button
            type="button"
            className="settings-modal-done"
            onClick={onClose}
          >
            Готово
          </button>
        </footer>
      </div>
    </div>
  );
}
