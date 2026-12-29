/** Sidebar footer profile trigger opening a quiet popover menu (separates Settings & SignOut). */

import { useCallback, useEffect, useRef, useState } from "react";
import { getInitials } from "../../../core/format";
import { usePresence } from "../../../shared/hooks/usePresence";
import { IconChevron, IconLogOut, IconSettings, IconShield } from "../../../shared/ui/icons";
import type { AuthUser } from "../../../types/auth";
import { useMenuDismiss } from "./useMenuDismiss";

type Props = {
  collapsed: boolean;
  currentUser: AuthUser | null;
  releaseVersion: string;
  releaseUnseen: boolean;
  onOpenRelease: () => void;
  onAdmin?: () => void;
  onSettings: () => void;
  onSignOut?: () => void;
};

export function SidebarFooter({
  collapsed,
  currentUser,
  releaseVersion,
  releaseUnseen,
  onOpenRelease,
  onAdmin,
  onSettings,
  onSignOut,
}: Props) {
  const [open, setOpen] = useState(false);
  const { mounted: menuMounted, state: menuState } = usePresence(open, 122);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (collapsed) setOpen(false);
  }, [collapsed]);

  useMenuDismiss({
    open,
    onClose: closeMenu,
    menuRef,
    excludeRefs: [triggerBtnRef],
    triggerRef: triggerBtnRef,
    manageFocus: true,
  });

  const displayName = currentUser?.name || "Профиль";
  const displaySub = currentUser?.role === "admin" ? "Администратор" : `v${releaseVersion}`;

  return (
    <div className="sidebar-foot">
      {menuMounted ? (
        <div
          ref={menuRef}
          className="sidebar-profile-menu"
          data-state={menuState}
          role="menu"
          aria-label="Меню профиля"
          aria-hidden={menuState === "closing" || undefined}
        >
          <button
            type="button"
            role="menuitem"
            className="sidebar-profile-item"
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            <IconSettings size={15} />
            <span>Настройки</span>
          </button>

          {currentUser?.role === "admin" && onAdmin ? (
            <button
              type="button"
              role="menuitem"
              className="sidebar-profile-item"
              onClick={() => {
                setOpen(false);
                onAdmin();
              }}
            >
              <IconShield size={15} />
              <span>Панель администратора</span>
            </button>
          ) : null}

          <button
            type="button"
            role="menuitem"
            className="sidebar-profile-item"
            onClick={() => {
              setOpen(false);
              onOpenRelease();
            }}
          >
            <span className="sidebar-release-label">Что нового</span>
            <span className="sidebar-release-pill">
              {releaseVersion}
              {releaseUnseen ? <span className="sidebar-release-dot" aria-hidden="true" /> : null}
            </span>
          </button>

          {currentUser && onSignOut ? (
            <>
              <div className="sidebar-profile-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="sidebar-profile-item is-danger"
                onClick={() => {
                  setOpen(false);
                  onSignOut();
                }}
              >
                <IconLogOut size={15} />
                <span>Выйти</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      <button
        ref={triggerBtnRef}
        type="button"
        className={`sidebar-profile-btn${open ? " is-open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        tabIndex={collapsed ? -1 : 0}
      >
        <span className="sidebar-avatar" aria-hidden="true">
          {getInitials(currentUser?.name, currentUser?.email)}
          {releaseUnseen ? <span className="sidebar-avatar-dot" aria-hidden="true" /> : null}
        </span>
        <span className="sidebar-profile-copy">
          <span className="sidebar-user-name">{displayName}</span>
          <span className="sidebar-user-sub">{displaySub}</span>
        </span>
        <IconChevron size={14} className={`sidebar-profile-chev${open ? " is-open" : ""}`} />
      </button>
    </div>
  );
}
