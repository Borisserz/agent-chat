/** Shared Admin Panel UI primitives: DirtySaveBar, AdminEmptyState, AdminSearchInput, row props. */

import type { KeyboardEvent, ReactNode } from "react";
import { usePresence } from "../../shared/hooks/usePresence";
import { Button } from "../../shared/ui/Button";
import { IconRefresh, IconSearch, IconX } from "../../shared/ui/icons";

type DirtySaveBarProps = {
  dirty: boolean;
  saving: boolean;
  savedNotice: boolean;
  saveDisabled?: boolean;
  controlsDisabled?: boolean;
  onSave: () => void;
  onReset: () => void;
  children?: ReactNode;
};

export function DirtySaveBar({
  dirty,
  saving,
  savedNotice,
  saveDisabled = false,
  controlsDisabled = false,
  onSave,
  onReset,
  children,
}: DirtySaveBarProps) {
  const presence = usePresence(dirty, 180);
  const showActions = Boolean(children) || (!dirty && savedNotice);

  return (
    <>
      <div
        className={`admin-dirty-collapse${dirty ? " is-open" : ""}`}
        aria-hidden={!dirty}
        inert={!dirty}
      >
        <div className="admin-dirty-collapse-inner">
          {presence.mounted ? (
            <div
              className="admin-dirty-bar"
              data-state={presence.state}
              role="status"
            >
              <span>Есть несохранённые изменения</span>
              <div className="admin-dirty-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onReset}
                  disabled={controlsDisabled}
                >
                  Сбросить
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={onSave}
                  disabled={controlsDisabled || saveDisabled}
                >
                  {saving ? "Сохраняю…" : "Сохранить"}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {showActions ? (
        <div className="admin-actions">
          {children}
          {savedNotice && !dirty ? (
            <span className="admin-saved-pill" role="status">
              Сохранено
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

type AdminEmptyStateProps = {
  message: string;
  isError?: boolean;
  onRetry?: () => void;
  action?: ReactNode;
};

export function AdminEmptyState({
  message,
  isError = false,
  onRetry,
  action,
}: AdminEmptyStateProps) {
  return (
    <div className="admin-empty-state" role={isError ? "alert" : undefined}>
      <p className="admin-empty-title">{message}</p>
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <IconRefresh size={14} />
          <span>Повторить</span>
        </Button>
      ) : (
        action
      )}
    </div>
  );
}

type AdminSearchInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  clearLabel: string;
  compact?: boolean;
};

export function AdminSearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  clearLabel,
  compact = false,
}: AdminSearchInputProps) {
  const iconSize = compact ? 13 : 14;
  return (
    <div className={`admin-search-wrap${compact ? " is-compact-wrap" : ""}`}>
      <IconSearch size={iconSize} className="admin-search-ico" />
      <input
        className={`admin-search is-with-ico${compact ? " is-compact" : ""}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
      />
      {value ? (
        <button
          type="button"
          className="admin-search-clear"
          onClick={() => onChange("")}
          aria-label={clearLabel}
        >
          <IconX size={compact ? 12 : 13} />
        </button>
      ) : null}
    </div>
  );
}

export function clickableRowProps(onActivate: () => void) {
  return {
    tabIndex: 0,
    onClick: onActivate,
    onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onActivate();
      }
    },
  };
}
