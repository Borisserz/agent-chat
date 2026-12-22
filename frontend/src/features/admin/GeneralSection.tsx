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

const RETENTION_MIN = 1;
const RETENTION_MAX = 3650;

function parseRetention(raw: string): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      value: null,
      error: `Укажите число дней от ${RETENTION_MIN} до ${RETENTION_MAX}`,
    };
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < RETENTION_MIN || value > RETENTION_MAX) {
    return {
      value: null,
      error: `Введите целое число от ${RETENTION_MIN} до ${RETENTION_MAX}`,
    };
  }
  return { value, error: null };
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

  const retention = parseRetention(retentionDraft);
  const isDirty = Boolean(
    settings &&
      (signup !== settings.signup_enabled ||
        retentionDraft.trim() !== String(settings.deleted_chat_retention_days)),
  );

  function resetDraft() {
    if (!settings) return;
    setSignup(settings.signup_enabled);
    setRetentionDraft(String(settings.deleted_chat_retention_days));
    setSavedNotice(false);
  }

  async function save() {
    if (retention.value === null) return;
    setSaving(true);
    setSavedNotice(false);
    onError(null);
    try {
      const next = await adminApi.saveSettings({
        signup_enabled: signup,
        deleted_chat_retention_days: retention.value,
      });
      setSettings(next);
      setSignup(next.signup_enabled);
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
        <div>
          <input
            className="admin-days-input"
            type="number"
            inputMode="numeric"
            min={RETENTION_MIN}
            max={RETENTION_MAX}
            step={1}
            aria-label="Хранение архива чатов, дней"
            aria-invalid={Boolean(retention.error)}
            value={retentionDraft}
            onChange={(event) => {
              setRetentionDraft(event.target.value);
              setSavedNotice(false);
            }}
          />
          {retention.error ? (
            <div className="admin-field-error" role="alert">
              {retention.error}
            </div>
          ) : null}
        </div>
      </div>

      {isDirty ? (
        <div className="admin-dirty-bar" role="status">
          <span>Есть несохранённые изменения</span>
          <div className="admin-dirty-actions">
            <Button variant="ghost" size="sm" onClick={resetDraft} disabled={saving}>
              Сбросить
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void save()}
              disabled={saving || Boolean(retention.error)}
            >
              {saving ? "Сохраняю…" : "Сохранить"}
            </Button>
          </div>
        </div>
      ) : savedNotice ? (
        <div className="admin-actions">
          <span className="admin-saved-pill" role="status">
            Сохранено
          </span>
        </div>
      ) : null}
    </div>
  );
}
