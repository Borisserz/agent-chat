/** Agent Chat settings modal — current account + reactive theme + live backend/DB status. */

import { useTheme } from "../../shared/hooks/useTheme";
import { Button } from "../../shared/ui/Button";
import { DialogShell } from "../../shared/ui/DialogShell";
import type { AuthUser } from "../../types/auth";
import type { HealthSnapshot } from "../../types/system";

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
  const { theme, setTheme } = useTheme();

  const apiStatus = healthChecking && !health
    ? "amber"
    : healthError
      ? "red"
      : health !== null
        ? "green"
        : "amber";

  const dbStatus = healthChecking && !health
    ? "amber"
    : healthError || (health !== null && health.db !== "ok")
      ? "red"
      : health?.db === "ok"
        ? "green"
        : "amber";

  const modelStatus = healthChecking && !health
    ? "amber"
    : healthError
      ? "red"
      : health?.model === "ok"
        ? "green"
        : health !== null && health.model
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
            : health !== null
              ? "Нет соединения с БД"
              : "Проверяю…",
    },
    {
      id: "model",
      label: "Модель LLM",
      status: modelStatus,
      hint:
        modelStatus === "green"
          ? null
          : healthError
            ? "Нет ответа от /api/health"
            : health !== null && health.model
              ? `Недоступна (${health.model})`
              : "Проверяю…",
    },
  ] as const;

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      eyebrow="Agent Chat"
      title="Настройки"
      size="md"
      footer={
        <Button variant="primary" className="ui-btn-full" onClick={onClose}>
          Готово
        </Button>
      }
    >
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
          Тема оформления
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
              onClick={() => setTheme(id)}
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
                aria-hidden="true"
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
    </DialogShell>
  );
}
