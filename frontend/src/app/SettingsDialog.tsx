/** Unified Settings & Admin dialog — personal controls for everyone, system tools for admins. */

import { useEffect, useState, type ReactNode } from "react";
import {
  ArchiveSection,
  ConnectionSection,
  GeneralSection,
  UsageSection,
} from "../features/admin";
import { Badge } from "../shared/ui/Badge";
import { Button } from "../shared/ui/Button";
import {
  IconActivity,
  IconBarChart,
  IconCpu,
  IconPalette,
  IconRefresh,
  IconShield,
  IconSliders,
  IconUsers,
  IconX,
} from "../shared/ui/icons";
import { ModalDialog } from "../shared/ui/ModalDialog";
import { ThemePicker } from "../shared/ui/ThemePicker";
import type { ToastTone } from "../shared/ui/ToastBar";
import type { AuthUser } from "../types/auth";
import type { HealthSnapshot } from "../types/system";

export type SettingsTab =
  | "profile"
  | "theme"
  | "services"
  | "archive"
  | "usage"
  | "connection"
  | "general";

type NavItem = {
  id: SettingsTab;
  label: string;
  hint: string;
  icon: ReactNode;
};

const PERSONAL_ITEMS: NavItem[] = [
  { id: "profile", label: "Профиль", hint: "Учётная запись и роль", icon: <IconUsers size={16} /> },
  { id: "theme", label: "Оформление", hint: "Светлая, тёмная или системная", icon: <IconPalette size={16} /> },
  { id: "services", label: "Сервисы", hint: "Состояние API, БД и модели", icon: <IconActivity size={16} /> },
];

const SYSTEM_ITEMS: NavItem[] = [
  { id: "archive", label: "Пользователи и чаты", hint: "Активные и архивные переписки", icon: <IconShield size={16} /> },
  { id: "usage", label: "Использование", hint: "Токены по пользователям и архиву", icon: <IconBarChart size={16} /> },
  { id: "connection", label: "Модель и API", hint: "OpenAI-совместимый провайдер", icon: <IconCpu size={16} /> },
  { id: "general", label: "Общие", hint: "Регистрация и хранение архива", icon: <IconSliders size={16} /> },
];

type Props = {
  open: boolean;
  initialTab: SettingsTab;
  onClose: () => void;
  currentUser: AuthUser | null;
  health: HealthSnapshot | null;
  healthError: boolean;
  healthChecking: boolean;
  onRefreshHealth: () => void;
  onToast?: (message: string, ms?: number, tone?: ToastTone) => void;
};

export function SettingsDialog({
  open,
  initialTab,
  onClose,
  currentUser,
  health,
  healthError,
  healthChecking,
  onRefreshHealth,
  onToast,
}: Props) {
  const isAdmin = currentUser?.role === "admin";
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [archiveJumpUserId, setArchiveJumpUserId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      const isSystem = SYSTEM_ITEMS.some((i) => i.id === initialTab);
      setTab(isSystem && !isAdmin ? "profile" : initialTab);
      setError(null);
    }
  }, [open, initialTab, isAdmin]);

  const allItems = isAdmin ? [...PERSONAL_ITEMS, ...SYSTEM_ITEMS] : PERSONAL_ITEMS;
  const activeMeta = allItems.find((item) => item.id === tab) ?? PERSONAL_ITEMS[0];

  const apiStatus =
    healthChecking && !health ? "amber" : healthError ? "red" : health !== null ? "green" : "amber";
  const dbStatus =
    healthChecking && !health
      ? "amber"
      : healthError || (health !== null && health.db !== "ok")
        ? "red"
        : health?.db === "ok"
          ? "green"
          : "amber";
  const modelStatus =
    healthChecking && !health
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
      hint: apiStatus === "green" ? null : healthError ? "Сервер недоступен" : "Проверяю…",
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

  const statusTone = (status: "green" | "amber" | "red") =>
    status === "green" ? "ok" : status === "amber" ? "warn" : "danger";
  const statusLabel = (status: "green" | "amber" | "red") =>
    status === "green" ? "Готово" : status === "amber" ? "Проверка" : "Нет связи";

  const switchTab = (next: SettingsTab) => {
    setTab(next);
    setError(null);
    if (next !== "archive") {
      setArchiveJumpUserId(null);
    }
  };

  const userInitials = currentUser
    ? (currentUser.name || currentUser.email)
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() ?? "")
        .join("") || "A"
    : "A";

  return (
    <ModalDialog open={open} onClose={onClose} className="admin-panel">
      {({ titleId }) => (
        <div className={`admin-panel-sheet${isAdmin ? "" : " is-compact"}`}>
          <aside className="admin-nav">
            <div className="admin-nav-brand">
              <h2 id={titleId} className="admin-panel-title">
                Настройки
              </h2>
              <p className="admin-panel-sub">Agent Chat</p>
            </div>

            <nav className="admin-nav-list" aria-label="Разделы настроек">
              <p className="admin-nav-group-label">Личное</p>
              {PERSONAL_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={tab === item.id ? "page" : undefined}
                  className={`admin-nav-item${tab === item.id ? " is-active" : ""}`}
                  onClick={() => switchTab(item.id)}
                >
                  <span className="admin-nav-ico" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                </button>
              ))}

              {isAdmin ? (
                <>
                  <p className="admin-nav-group-label is-spaced">Система</p>
                  {SYSTEM_ITEMS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={tab === item.id ? "page" : undefined}
                      className={`admin-nav-item${tab === item.id ? " is-active" : ""}`}
                      onClick={() => switchTab(item.id)}
                    >
                      <span className="admin-nav-ico" aria-hidden="true">
                        {item.icon}
                      </span>
                      <span>{item.label}</span>
                    </button>
                  ))}
                </>
              ) : null}
            </nav>
          </aside>

          <div className="admin-main">
            <header className="admin-panel-head">
              <div className="admin-panel-head-copy">
                <h3 className="admin-main-title">{activeMeta.label}</h3>
                <p className="admin-main-hint">{activeMeta.hint}</p>
              </div>
              <button
                type="button"
                className="admin-panel-x"
                onClick={onClose}
                aria-label="Закрыть"
                title="Закрыть (Esc)"
              >
                <IconX size={16} />
              </button>
            </header>

            {error ? (
              <div className="admin-panel-error" role="alert">
                <span>{error}</span>
                <button
                  type="button"
                  className="admin-error-dismiss"
                  onClick={() => setError(null)}
                  aria-label="Скрыть ошибку"
                >
                  <IconX size={14} />
                </button>
              </div>
            ) : null}

            {tab === "profile" ? (
              <div className="admin-stack">
                {currentUser ? (
                  <div className="settings-profile-card">
                    <div className="settings-profile-hero">
                      <span className="settings-profile-avatar" aria-hidden="true">
                        {userInitials}
                      </span>
                      <div className="settings-profile-identity">
                        <strong>{currentUser.name}</strong>
                        <span>{currentUser.email}</span>
                      </div>
                      <Badge tone={currentUser.role === "admin" ? "accent" : "neutral"} mono>
                        {currentUser.role}
                      </Badge>
                    </div>
                    <dl className="settings-account-list settings-profile-rows">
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
                        <dd>{currentUser.role === "admin" ? "Администратор" : "Пользователь"}</dd>
                      </div>
                    </dl>
                  </div>
                ) : (
                  <p className="admin-empty">Авторизация отключена</p>
                )}
              </div>
            ) : null}

            {tab === "theme" ? (
              <div className="admin-stack">
                <ThemePicker />
              </div>
            ) : null}

            {tab === "services" ? (
              <div className="admin-stack">
                <div className="settings-health-head">
                  <span className="admin-note">Проверка подключения к сервисам</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onRefreshHealth}
                    disabled={healthChecking}
                  >
                    <IconRefresh size={14} />
                    <span>{healthChecking ? "Проверяю…" : "Обновить"}</span>
                  </Button>
                </div>
                <ul className="desk-health-list settings-services-card">
                  {probes.map((p) => (
                    <li key={p.id} className="desk-health-row">
                      <span className={`desk-health-dot is-${p.status}`} aria-hidden="true" />
                      <span className="desk-health-label">{p.label}</span>
                      <Badge tone={statusTone(p.status)} dot>
                        {statusLabel(p.status)}
                      </Badge>
                      {p.hint ? <span className="desk-health-hint">{p.hint}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {isAdmin && tab === "archive" ? (
              <ArchiveSection
                onError={setError}
                initialUserId={archiveJumpUserId}
                onToast={onToast}
              />
            ) : null}

            {isAdmin && tab === "usage" ? (
              <UsageSection
                onError={setError}
                onSelectUser={(userId) => {
                  setArchiveJumpUserId(userId);
                  setTab("archive");
                  setError(null);
                }}
              />
            ) : null}

            {isAdmin && tab === "connection" ? (
              <ConnectionSection onError={setError} />
            ) : null}

            {isAdmin && tab === "general" ? (
              <GeneralSection onError={setError} />
            ) : null}
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
