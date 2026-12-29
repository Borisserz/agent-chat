/** Personal account profile tab inside SettingsDialog. */

import { useEffect, useRef, useState } from "react";
import { AUTH_EXPIRED_EVENT, authApi } from "../../api";
import { ApiError, getErrorMessage } from "../../core/errors";
import { formatUserRole, getInitials } from "../../core/format";
import { useToast } from "../../shared/providers/ToastProvider";
import { Badge } from "../../shared/ui/Badge";
import { useConfirm } from "../../shared/ui/ConfirmModal";
import { IconEdit, IconLogOut } from "../../shared/ui/icons";
import type { AuthUser } from "../../types/auth";

type ProfileTabProps = {
  currentUser: AuthUser | null;
  onUserUpdated?: (user: AuthUser) => void;
};

const PROMPT_MAX = 8000;

export function ProfileTab({ currentUser, onUserUpdated }: ProfileTabProps) {
  const confirm = useConfirm();
  const showToast = useToast();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const nameDraftRef = useRef(currentUser?.name ?? "");
  const promptDraftRef = useRef(currentUser?.system_prompt ?? "");
  const savedNameRef = useRef(currentUser?.name ?? "");
  const savedPromptRef = useRef(currentUser?.system_prompt ?? "");
  const inFlightNameRef = useRef<string | null>(null);
  const inFlightPromptRef = useRef<string | null>(null);
  const signedOutRef = useRef(false);
  const onUserUpdatedRef = useRef(onUserUpdated);
  const showToastRef = useRef(showToast);
  const [signingOutAll, setSigningOutAll] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(currentUser?.name ?? "");
  const [promptDraft, setPromptDraft] = useState(currentUser?.system_prompt ?? "");
  const [savingName, setSavingName] = useState(false);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [savedField, setSavedField] = useState<"name" | "prompt" | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  const flashSaved = (field: "name" | "prompt") => {
    setSavedField(field);
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => {
      savedTimerRef.current = null;
      setSavedField(null);
    }, 2200);
  };

  nameDraftRef.current = nameDraft;
  promptDraftRef.current = promptDraft;
  savedNameRef.current = currentUser?.name ?? "";
  savedPromptRef.current = currentUser?.system_prompt ?? "";
  onUserUpdatedRef.current = onUserUpdated;
  showToastRef.current = showToast;

  useEffect(() => {
    setNameDraft(currentUser?.name ?? "");
    setEditingName(false);
  }, [currentUser?.name]);

  useEffect(() => {
    setPromptDraft(currentUser?.system_prompt ?? "");
  }, [currentUser?.system_prompt]);

  useEffect(() => {
    if (editingName) nameInputRef.current?.focus();
  }, [editingName]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      if (signedOutRef.current) return;
      const nextName = nameDraftRef.current.trim();
      const nextPrompt = promptDraftRef.current.trim();
      const payload: { name?: string; system_prompt?: string } = {};
      if (
        nextName &&
        nextName !== savedNameRef.current &&
        nextName !== inFlightNameRef.current
      ) {
        payload.name = nextName;
      }
      if (
        nextPrompt !== savedPromptRef.current &&
        nextPrompt !== inFlightPromptRef.current
      ) {
        payload.system_prompt = nextPrompt;
      }
      if (!payload.name && payload.system_prompt === undefined) return;
      void authApi
        .updateProfile(payload)
        .then((updated) => {
          savedNameRef.current = updated.name;
          savedPromptRef.current = updated.system_prompt ?? "";
          onUserUpdatedRef.current?.(updated);
        })
        .catch((err) => {
          if (err instanceof ApiError && err.status === 401) {
            window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
            return;
          }
          showToastRef.current(
            getErrorMessage(err, "Не удалось сохранить изменения профиля"),
            "danger",
            3600,
          );
        });
    };
  }, []);

  if (!currentUser) {
    return (
      <div className="admin-stack">
        <p className="admin-empty">Авторизация отключена</p>
      </div>
    );
  }

  const savedPrompt = currentUser.system_prompt ?? "";

  const handleAuthError = (err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) {
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
      return;
    }
    showToast(getErrorMessage(err, fallback), "danger", 3600);
  };

  const handleSaveName = async () => {
    const nextName = nameDraft.trim();
    if (!nextName) {
      setNameDraft(currentUser.name);
      setEditingName(false);
      return;
    }
    if (savingName || nextName === currentUser.name) {
      setEditingName(false);
      setNameDraft(currentUser.name);
      return;
    }
    setSavingName(true);
    inFlightNameRef.current = nextName;
    try {
      const updated = await authApi.updateProfile({ name: nextName });
      savedNameRef.current = updated.name;
      onUserUpdated?.(updated);
      flashSaved("name");
    } catch (err) {
      handleAuthError(err, "Не удалось сохранить имя");
      setNameDraft(currentUser.name);
    } finally {
      if (inFlightNameRef.current === nextName) inFlightNameRef.current = null;
      setSavingName(false);
      setEditingName(false);
    }
  };

  const handleSavePrompt = async () => {
    const nextPrompt = promptDraft.trim();
    if (savingPrompt || nextPrompt === savedPrompt) {
      setPromptDraft(savedPrompt);
      return;
    }
    setSavingPrompt(true);
    inFlightPromptRef.current = nextPrompt;
    try {
      const updated = await authApi.updateProfile({ system_prompt: nextPrompt });
      savedPromptRef.current = updated.system_prompt ?? "";
      onUserUpdated?.(updated);
      flashSaved("prompt");
    } catch (err) {
      handleAuthError(err, "Не удалось сохранить системный промпт");
      setPromptDraft(savedPrompt);
    } finally {
      if (inFlightPromptRef.current === nextPrompt) inFlightPromptRef.current = null;
      setSavingPrompt(false);
    }
  };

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
      signedOutRef.current = true;
      window.dispatchEvent(
        new CustomEvent(AUTH_EXPIRED_EVENT, {
          detail: { silent: true, notice: "Вы вышли на всех устройствах." },
        }),
      );
    } catch (err) {
      handleAuthError(err, "Не удалось завершить сессии на всех устройствах");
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
          <Badge tone={currentUser.role === "admin" ? "accent" : "neutral"}>
            {formatUserRole(currentUser.role)}
          </Badge>
        </div>
        <dl className="settings-account-list settings-profile-rows">
          <div className="settings-account-row settings-profile-name-row">
            <dt className="settings-profile-name-label">
              <span>Имя</span>
              {savedField === "name" ? (
                <span className="settings-profile-saved" role="status">
                  Сохранено
                </span>
              ) : null}
            </dt>
            <dd>
              {editingName ? (
                <input
                  ref={nameInputRef}
                  className="settings-profile-name-input"
                  value={nameDraft}
                  maxLength={120}
                  aria-label="Имя"
                  disabled={savingName}
                  onChange={(event) => setNameDraft(event.target.value)}
                  onBlur={() => void handleSaveName()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleSaveName();
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setNameDraft(currentUser.name);
                      setEditingName(false);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="settings-profile-name-display"
                  onClick={() => setEditingName(true)}
                >
                  <span>{currentUser.name}</span>
                  <IconEdit size={14} />
                </button>
              )}
            </dd>
          </div>
          <div className="settings-account-row">
            <dt>Email</dt>
            <dd>{currentUser.email}</dd>
          </div>
          <div className="settings-account-row">
            <dt>Роль</dt>
            <dd>{formatUserRole(currentUser.role)}</dd>
          </div>
        </dl>
        <div className="settings-profile-prompt">
          <div className="settings-profile-prompt-copy">
            <div className="settings-profile-prompt-title">
              <strong>Системный промпт</strong>
              {savedField === "prompt" ? (
                <span className="settings-profile-saved" role="status">
                  Сохранено
                </span>
              ) : null}
            </div>
            <span>Личные инструкции для ваших чатов.</span>
          </div>
          <textarea
            className="settings-profile-prompt-input"
            rows={4}
            maxLength={PROMPT_MAX}
            aria-label="Системный промпт"
            placeholder="Например: отвечай коротко и по делу"
            value={promptDraft}
            disabled={savingPrompt}
            onChange={(event) => setPromptDraft(event.target.value)}
            onBlur={() => void handleSavePrompt()}
          />
        </div>
        <div className="settings-profile-security">
          <div className="settings-profile-security-copy">
            <strong>Активные сессии</strong>
            <span>Завершить сессии на всех устройствах, включая текущее</span>
          </div>
          <button
            type="button"
            className={`settings-profile-icon-btn is-danger${signingOutAll ? " is-busy" : ""}`}
            disabled={signingOutAll}
            aria-label="Выйти на всех устройствах"
            title="Выйти на всех устройствах"
            onClick={() => void handleSignOutAll()}
          >
            <IconLogOut size={15} />
            <span>{signingOutAll ? "Выходим…" : "Выйти везде"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
