/** Admin general runtime settings: string-draft retention, registration toggle, isDirty bar. */

import { useCallback, useState } from "react";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminSettings } from "../../types/admin";
import { AdminEmptyState, DirtySaveBar } from "./AdminPrimitives";
import { useAdminSettings } from "./useAdminSettings";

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
  const [systemPrompt, setSystemPrompt] = useState("");
  const [saving, setSaving] = useState(false);

  const hydrate = useCallback((next: AdminSettings) => {
    setSignup(next.signup_enabled);
    setRetentionDraft(String(next.deleted_chat_retention_days));
    setSystemPrompt(next.system_prompt ?? "");
  }, []);

  const {
    settings,
    loading,
    reload,
    savedNotice,
    clearSavedNotice,
    saveSettings,
  } = useAdminSettings({
    errorFallback: "Не удалось загрузить общие настройки",
    onError,
    onHydrate: hydrate,
  });

  const retention = parseRetention(retentionDraft);
  const isDirty = Boolean(
    settings &&
      (signup !== settings.signup_enabled ||
        retentionDraft.trim() !== String(settings.deleted_chat_retention_days) ||
        systemPrompt !== (settings.system_prompt ?? "")),
  );

  function resetDraft() {
    if (!settings) return;
    hydrate(settings);
    clearSavedNotice();
  }

  async function save() {
    if (retention.value === null) return;
    setSaving(true);
    try {
      await saveSettings(
        {
          signup_enabled: signup,
          deleted_chat_retention_days: retention.value,
          system_prompt: systemPrompt,
        },
        "Не удалось сохранить настройки",
      );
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
      <AdminEmptyState
        message="Общие настройки недоступны"
        onRetry={reload}
      />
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
              clearSavedNotice();
            }}
          />
          <span className="admin-toggle-track" aria-hidden="true" />
        </label>
      </div>

      <div className="admin-setting-row">
        <div className="admin-setting-copy">
          <strong>Хранение архива чатов, дней</strong>
          <small>
            После срока хранения удалённые чаты и файлы очищаются, а расход токенов остаётся в статистике.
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
            aria-describedby={retention.error ? "admin-retention-error" : undefined}
            value={retentionDraft}
            onChange={(event) => {
              setRetentionDraft(event.target.value);
              clearSavedNotice();
            }}
          />
          {retention.error ? (
            <div id="admin-retention-error" className="admin-field-error" role="alert">
              {retention.error}
            </div>
          ) : null}
        </div>
      </div>

      <div className="admin-setting-row admin-setting-row-stack">
        <div className="admin-setting-copy">
          <strong>Системный промпт</strong>
          <small>
            Общий промпт для всех пользователей. Он всегда уходит в запрос вместе с личным промптом из профиля.
          </small>
        </div>
        <textarea
          className="admin-prompt-input"
          rows={5}
          aria-label="Системный промпт"
          value={systemPrompt}
          onChange={(event) => {
            setSystemPrompt(event.target.value);
            clearSavedNotice();
          }}
          placeholder="Например: отвечай кратко и по делу"
        />
      </div>

      <DirtySaveBar
        dirty={isDirty}
        saving={saving}
        savedNotice={savedNotice}
        saveDisabled={Boolean(retention.error)}
        controlsDisabled={saving}
        onSave={() => void save()}
        onReset={resetDraft}
      />
    </div>
  );
}
