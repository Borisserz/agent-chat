/** Sidebar footer bar with user name and separate Admin / Settings / SignOut buttons. */

import { IconLogOut, IconSettings, IconUsers } from "../../../shared/icons";

type Props = {
  collapsed: boolean;
  currentUser: { name: string; email: string; role: string } | null;
  onAdmin?: () => void;
  onSettings: () => void;
  onSignOut?: () => void;
};

export function SidebarFooter({
  collapsed,
  currentUser,
  onAdmin,
  onSettings,
  onSignOut,
}: Props) {
  return (
    <div className="liber-sidebar-foot">
      <div className="liber-sidebar-user-bar">
        {currentUser ? (
          <span
            className="liber-sidebar-user-name liber-side-label"
            title={currentUser.name}
          >
            {currentUser.name}
          </span>
        ) : null}
        <div className="liber-sidebar-foot-actions">
          {currentUser?.role === "admin" && onAdmin ? (
            <button
              type="button"
              className="liber-sidebar-icon-btn"
              onClick={onAdmin}
              data-tooltip="Админка"
              title={collapsed ? "Админка" : undefined}
              aria-label="Панель администратора"
            >
              <IconUsers size={16} />
            </button>
          ) : null}
          <button
            type="button"
            className="liber-sidebar-icon-btn"
            onClick={onSettings}
            data-tooltip="Настройки"
            title={collapsed ? "Настройки" : undefined}
            aria-label="Настройки"
          >
            <IconSettings size={16} />
          </button>
          {currentUser && onSignOut ? (
            <button
              type="button"
              className="liber-sidebar-icon-btn liber-sidebar-logout"
              onClick={onSignOut}
              data-tooltip="Выйти"
              title={collapsed ? "Выйти" : undefined}
              aria-label="Выйти"
            >
              <IconLogOut size={16} />
            </button>
          ) : null}
        </div>
      </div>
      <span className="liber-sidebar-foot-dot" aria-hidden />
    </div>
  );
}
