/** Unified Settings dialog shell — personal tabs built in, admin tabs injected via slot. */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  IconActivity,
  IconBarChart,
  IconCpu,
  IconPalette,
  IconShield,
  IconSliders,
  IconUsers,
  IconX,
} from "../../shared/ui/icons";
import { ModalDialog } from "../../shared/ui/ModalDialog";
import { useAppConfig } from "../../shared/providers/AppConfigProvider";
import type { AuthUser } from "../../types/auth";
import { ProfileTab } from "./ProfileTab";
import { ServicesTab } from "./ServicesTab";
import { ThemeTab } from "./ThemeTab";
import { useHealthStatus } from "./useHealthStatus";

type AdminSlotTab = "archive" | "usage" | "connection" | "general";

export type SettingsTab = "profile" | "theme" | "services" | AdminSlotTab;

type NavItem = {
  id: SettingsTab;
  label: string;
  hint: string;
  icon: ReactNode;
};

const PERSONAL_ITEMS: NavItem[] = [
  { id: "profile", label: "Профиль", hint: "Учётная запись и роль", icon: <IconUsers size={16} /> },
  { id: "theme", label: "Оформление", hint: "Тема и зимнее оформление", icon: <IconPalette size={16} /> },
];

const SYSTEM_ITEMS: NavItem[] = [
  { id: "archive", label: "Пользователи и чаты", hint: "Активные и архивные переписки", icon: <IconShield size={16} /> },
  { id: "usage", label: "Использование", hint: "Токены по пользователям и архиву", icon: <IconBarChart size={16} /> },
  { id: "connection", label: "Модель и API", hint: "Подключение и список моделей", icon: <IconCpu size={16} /> },
  { id: "services", label: "Сервисы", hint: "Состояние API, БД и модели", icon: <IconActivity size={16} /> },
  { id: "general", label: "Общие", hint: "Регистрация и хранение архива", icon: <IconSliders size={16} /> },
];

function isAdminSlotTab(tab: SettingsTab): tab is AdminSlotTab {
  return tab === "archive" || tab === "usage" || tab === "connection" || tab === "general";
}

function isSystemTab(tab: SettingsTab): boolean {
  return tab === "services" || isAdminSlotTab(tab);
}

export type SettingsDialogProps = {
  open: boolean;
  initialTab: SettingsTab;
  onClose: () => void;
  currentUser: AuthUser | null;
  onUserUpdated?: (user: AuthUser) => void;
  renderAdminTab?: (props: {
    tab: AdminSlotTab;
    initialArchiveUserId: string | null;
    onInspectUser: (userId: string) => void;
    onModelSaved: () => void;
  }) => ReactNode;
};

export function SettingsDialog({
  open,
  initialTab,
  onClose,
  currentUser,
  onUserUpdated,
  renderAdminTab,
}: SettingsDialogProps) {
  const isAdmin = currentUser?.role === "admin" && Boolean(renderAdminTab);
  const [tab, setTab] = useState<SettingsTab>(() => (isSystemTab(initialTab) && !isAdmin ? "profile" : initialTab));
  const [archiveUserId, setArchiveUserId] = useState<string | null>(null);
  const { health, healthError, checking, refresh } = useHealthStatus(
    open && isAdmin && tab === "services",
  );
  const { reload: reloadConfig } = useAppConfig();

  useEffect(() => {
    if (!open) {
      setArchiveUserId(null);
      return;
    }
    setTab(isSystemTab(initialTab) && !isAdmin ? "profile" : initialTab);
  }, [open, initialTab, isAdmin]);

  const switchTab = useCallback((next: SettingsTab) => {
    setTab(next);
    if (next !== "archive") setArchiveUserId(null);
  }, []);

  const handleInspectUser = useCallback((userId: string) => {
    setArchiveUserId(userId);
    setTab("archive");
  }, []);

  const handleRefreshHealth = useCallback(() => {
    void refresh();
  }, [refresh]);

  const handleModelSaved = useCallback(() => {
    void refresh();
    void reloadConfig();
  }, [refresh, reloadConfig]);

  const allItems = isAdmin ? [...PERSONAL_ITEMS, ...SYSTEM_ITEMS] : PERSONAL_ITEMS;
  const activeMeta = allItems.find((item) => item.id === tab) ?? PERSONAL_ITEMS[0];

  const renderNavGroup = (label: string, items: NavItem[], spaced = false) => (
    <>
      <p className={`admin-nav-group-label${spaced ? " is-spaced" : ""}`}>{label}</p>
      {items.map((item) => (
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
  );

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
              {renderNavGroup("Личное", PERSONAL_ITEMS)}
              {isAdmin ? renderNavGroup("Система", SYSTEM_ITEMS, true) : null}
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

            {tab === "profile" ? (
              <ProfileTab currentUser={currentUser} onUserUpdated={onUserUpdated} />
            ) : null}
            {tab === "theme" ? <ThemeTab /> : null}
            {isAdmin && tab === "services" ? (
              <ServicesTab
                health={health}
                healthError={healthError}
                healthChecking={checking}
                onRefresh={handleRefreshHealth}
              />
            ) : null}
            {isAdmin && isAdminSlotTab(tab) && renderAdminTab
              ? renderAdminTab({
                  tab,
                  initialArchiveUserId: archiveUserId,
                  onInspectUser: handleInspectUser,
                  onModelSaved: handleModelSaved,
                })
              : null}
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
