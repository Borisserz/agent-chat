/** Admin general runtime settings: registration toggle & archive retention days. */

import { useEffect, useState } from "react";
import { adminApi } from "../../api/endpoints";
import type { AdminSettings } from "../../domain/chatTypes";
import { errorText } from "./adminFormat";

type Props = {
  onError: (value: string | null) => void;
};

export function GeneralSection({ onError }: Props) {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [signup, setSignup] = useState(true);
  const [retention, setRetention] = useState(30);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    onError(null);
    void adminApi
      .settings()
      .then((next) => {
        if (cancelled) return;
        setSettings(next);
        setSignup(next.signup_enabled);
        setRetention(next.deleted_chat_retention_days);
      })
      .catch((err) => {
        if (!cancelled) onError(errorText(err, "Не удалось загрузить общие настройки"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  function clampRetention(value: number): number {
    if (!Number.isFinite(value)) return 1;
    return Math.min(3650, Math.max(1, Math.trunc(value)));
  }

  async function save() {
    const safeRetention = clampRetention(retention);
    setRetention(safeRetention);
    setSaving(true);
    setSavedNotice(false);
    onError(null);
    try {
      const next = await adminApi.saveSettings({
        signup_enabled: signup,
        deleted_chat_retention_days: safeRetention,
      });
      setSettings(next);
      setRetention(next.deleted_chat_retention_days);
      setSavedNotice(true);
    } catch (err) {
      onError(errorText(err, "Не удалось сохранить настройки"));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <p className="admin-empty">Загружаю настройки…</p>;
  if (!settings) return <p className="admin-empty">Общие настройки недоступны</p>;

  return (
    <div className="admin-stack admin-form-shell">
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
          min={1}
          max={3650}
          aria-label="Хранение архива чатов, дней"
          value={retention}
          onChange={(event) => {
            const parsed = Number(event.target.value);
            setRetention(Number.isFinite(parsed) ? parsed : 1);
            setSavedNotice(false);
          }}
          onBlur={() => setRetention((prev) => clampRetention(prev))}
        />
      </div>

      <div className="admin-actions">
        <button
          type="button"
          className="admin-primary-btn"
          onClick={() => void save()}
          disabled={saving}
        >
          {saving ? "Сохраняю…" : "Сохранить"}
        </button>
        {savedNotice ? (
          <span className="admin-saved-pill" role="status">
            Сохранено
          </span>
        ) : null}
      </div>
    </div>
  );
}
