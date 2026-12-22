/** Sidebar footer bar with user name and separate Admin / Settings / SignOut buttons. */

import { IconLogOut, IconSettings, IconUsers } from "../../../shared/ui/icons";
import type { AuthUser } from "../../../types/auth";

type Props = {
  collapsed: boolean;
  currentUser: AuthUser | null;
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
    <div className="sidebar-foot">
      <div className="sidebar-user-bar">
        {currentUser ? (
          <span
            className="sidebar-user-name sidebar-label"
            title={currentUser.name}
          >
            {currentUser.name}
          </span>
        ) : null}
        <div className="sidebar-foot-actions">
          {currentUser?.role === "admin" && onAdmin ? (
            <button
              type="button"
              className="sidebar-icon-btn"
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
            className="sidebar-icon-btn"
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
              className="sidebar-icon-btn sidebar-logout"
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
      <span className="sidebar-foot-dot" aria-hidden />
    </div>
  );
}
