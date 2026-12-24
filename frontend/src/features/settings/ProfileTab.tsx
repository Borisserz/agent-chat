/** Personal account profile tab inside SettingsDialog. */

import { useState } from "react";
import { AUTH_EXPIRED_EVENT, authApi } from "../../api";
import { ApiError, getErrorMessage } from "../../core/errors";
import { getInitials } from "../../core/format";
import { useToast } from "../../shared/providers/ToastProvider";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { useConfirm } from "../../shared/ui/ConfirmModal";
import { IconLogOut } from "../../shared/ui/icons";
import type { AuthUser } from "../../types/auth";

type ProfileTabProps = {
  currentUser: AuthUser | null;
};

export function ProfileTab({ currentUser }: ProfileTabProps) {
  const confirm = useConfirm();
  const showToast = useToast();
  const [signingOutAll, setSigningOutAll] = useState(false);

  if (!currentUser) {
    return (
      <div className="admin-stack">
        <p className="admin-empty">Авторизация отключена</p>
      </div>
    );
  }

  const handleSignOutAll = async () => {
    if (signingOutAll) return;
    const confirmed = await confirm({
      eyebrow: "Безопасность",
      title: "Выйти на всех устройствах?",
      message:
        "Все активные сессии, включая текущую, будут немедленно завершены. Для продолжения работы потребуется войти снова.",
      confirmLabel: "Выйти везде",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!confirmed) return;

    setSigningOutAll(true);
    try {
      await authApi.signoutAll();
      window.dispatchEvent(
        new CustomEvent(AUTH_EXPIRED_EVENT, {
          detail: { silent: true, notice: "Вы вышли на всех устройствах." },
        }),
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
        return;
      }
      showToast(
        getErrorMessage(err, "Не удалось завершить сессии на всех устройствах"),
        "danger",
        3600,
      );
      setSigningOutAll(false);
    }
  };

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
        <div className="settings-profile-security">
          <div className="settings-profile-security-copy">
            <strong>Активные сессии</strong>
            <span>Завершить сессии на всех устройствах, включая текущее</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="settings-profile-signout-btn"
            disabled={signingOutAll}
            onClick={() => void handleSignOutAll()}
          >
            <IconLogOut size={14} />
            <span>{signingOutAll ? "Выходим…" : "Выйти на всех устройствах"}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
