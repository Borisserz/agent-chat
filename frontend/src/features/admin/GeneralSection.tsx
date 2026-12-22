/** Admin general runtime settings: string-draft retention, registration toggle, isDirty bar. */

import { useState } from "react";
import { adminApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { useAsyncResource } from "../../shared/hooks/useAsyncResource";
import { Button } from "../../shared/ui/Button";
import { IconRefresh } from "../../shared/ui/icons";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminSettings } from "../../types/admin";

type Props = {
  onError: (value: string | null) => void;
};

function clampRetention(raw: string): number {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value)) return 1;
  return Math.min(3650, Math.max(1, Math.trunc(value)));
}

export function GeneralSection({ onError }: Props) {
  const [signup, setSignup] = useState(true);
  const [retentionDraft, setRetentionDraft] = useState("30");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const {
    data: settings,
    setData: setSettings,
    loading,
    reload,
  } = useAsyncResource<AdminSettings>(
    () => adminApi.settings(),
    [],
    {
      errorFallback: "Не удалось загрузить общие настройки",
      onError,
      onSuccess: (next) => {
        setSignup(next.signup_enabled);
        setRetentionDraft(String(next.deleted_chat_retention_days));
      },
    },
  );

  const parsedRetention = clampRetention(retentionDraft);
  const isDirty = Boolean(
    settings &&
      (signup !== settings.signup_enabled ||
        parsedRetention !== settings.deleted_chat_retention_days),
  );

  function resetDraft() {
    if (!settings) return;
    setSignup(settings.signup_enabled);
    setRetentionDraft(String(settings.deleted_chat_retention_days));
    setSavedNotice(false);
  }

  async function save() {
    const safeRetention = clampRetention(retentionDraft);
    setRetentionDraft(String(safeRetention));
    setSaving(true);
    setSavedNotice(false);
    onError(null);
    try {
      const next = await adminApi.saveSettings({
        signup_enabled: signup,
        deleted_chat_retention_days: safeRetention,
      });
      setSettings(next);
      setRetentionDraft(String(next.deleted_chat_retention_days));
      setSavedNotice(true);
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось сохранить настройки"));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="admin-stack">
        <SkeletonRows count={2} />
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="admin-empty-state">
        <p className="admin-empty-title">Общие настройки недоступны</p>
        <Button variant="secondary" size="sm" onClick={reload}>
          <IconRefresh size={14} />
          <span>Повторить</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="admin-stack">
      <div className="admin-setting-row">
        <div className="admin-setting-copy">
          <strong>Регистрация новых пользователей</strong>
          <small>
            Если выключить, форма создания аккаунта будет закрыта для новых гостей.
          </small>
        </div>
        <label className="admin-toggle">
          <input
            type="checkbox"
            role="switch"
            aria-label="Регистрация новых пользователей"
            checked={signup}
            onChange={(event) => {
              setSignup(event.target.checked);
              setSavedNotice(false);
            }}
          />
          <span className="admin-toggle-track" aria-hidden="true" />
        </label>
      </div>

      <div className="admin-setting-row">
        <div className="admin-setting-copy">
          <strong>Хранение архива чатов, дней</strong>
          <small>
            После срока хранения удалённые чаты очищаются, а расход токенов остаётся в статистике.
          </small>
        </div>
        <input
          className="admin-days-input"
          type="number"
          inputMode="numeric"
          min={1}
          max={3650}
          aria-label="Хранение архива чатов, дней"
          value={retentionDraft}
          onChange={(event) => {
            setRetentionDraft(event.target.value);
            setSavedNotice(false);
          }}
          onBlur={() => setRetentionDraft(String(clampRetention(retentionDraft)))}
        />
      </div>

      {isDirty ? (
        <div className="admin-dirty-bar" role="status">
          <span>Есть несохранённые изменения</span>
          <div className="admin-dirty-actions">
            <Button variant="ghost" size="sm" onClick={resetDraft} disabled={saving}>
              Сбросить
            </Button>
            <Button variant="primary" size="sm" onClick={() => void save()} disabled={saving}>
              {saving ? "Сохраняю…" : "Сохранить"}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="admin-actions">
        <Button
          variant="primary"
          size="sm"
          onClick={() => void save()}
          disabled={saving || !isDirty}
        >
          {saving ? "Сохраняю…" : "Сохранить"}
        </Button>
        {savedNotice && !isDirty ? (
          <span className="admin-saved-pill" role="status">
            Сохранено
          </span>
        ) : null}
      </div>
    </div>
  );
}
