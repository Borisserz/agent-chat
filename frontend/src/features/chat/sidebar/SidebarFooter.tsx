/** Sidebar footer profile trigger opening a quiet popover menu (separates Settings & SignOut). */

import { useEffect, useRef, useState } from "react";
import { IconChevron, IconLogOut, IconSettings, IconShield } from "../../../shared/ui/icons";
import type { AuthUser } from "../../../types/auth";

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

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "A";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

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
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (collapsed) setOpen(false);
  }, [collapsed]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [open]);

  const displayName = currentUser?.name || "Профиль";
  const displaySub = currentUser?.role === "admin" ? "Администратор" : `v${releaseVersion}`;

  return (
    <div className="sidebar-foot" ref={rootRef}>
      {open ? (
        <div className="sidebar-profile-menu" role="menu" aria-label="Меню профиля">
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
              <span>Админка</span>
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
        type="button"
        className={`sidebar-profile-btn${open ? " is-open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        tabIndex={collapsed ? -1 : 0}
      >
        <span className="sidebar-avatar" aria-hidden="true">
          {getInitials(displayName)}
          {releaseUnseen ? <span className="sidebar-avatar-dot" /> : null}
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
