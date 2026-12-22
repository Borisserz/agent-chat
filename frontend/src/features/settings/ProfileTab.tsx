/** Personal account profile tab inside SettingsDialog. */

import { getInitials } from "../../core/format";
import { Badge } from "../../shared/ui/Badge";
import type { AuthUser } from "../../types/auth";

type ProfileTabProps = {
  currentUser: AuthUser | null;
};

export function ProfileTab({ currentUser }: ProfileTabProps) {
  if (!currentUser) {
    return (
      <div className="admin-stack">
        <p className="admin-empty">Авторизация отключена</p>
      </div>
    );
  }

  return (
    <div className="admin-stack">
      <div className="settings-profile-card">
        <div className="settings-profile-hero">
          <span className="settings-profile-avatar" aria-hidden="true">
            {getInitials(currentUser.name, currentUser.email)}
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
    </div>
  );
}
