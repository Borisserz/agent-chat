/** Admin OpenAI-compatible provider settings: PasswordInput, clear key, validation, isDirty bar. */

import { useMemo, useState } from "react";
import { adminApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { formatNumber } from "../../core/format";
import { useAsyncResource } from "../../shared/hooks/useAsyncResource";
import { Button } from "../../shared/ui/Button";
import { useConfirm } from "../../shared/ui/ConfirmModal";
import { IconCheck, IconRefresh, IconTrash } from "../../shared/ui/icons";
import { Input, PasswordInput } from "../../shared/ui/Input";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type {
  AdminModel,
  AdminModelTest,
  AdminSettings,
} from "../../types/admin";

type Props = {
  onError: (value: string | null) => void;
  onSaved?: () => void;
};

function validateUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "Укажите адрес API";
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return "Адрес должен начинаться с http:// или https://";
    }
    return null;
  } catch {
    return "Адрес должен начинаться с http:// или https://";
  }
}

export function ConnectionSection({ onError, onSaved }: Props) {
  const [path, setPath] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<AdminModel[]>([]);
  const [modelQuery, setModelQuery] = useState("");
  const [test, setTest] = useState<AdminModelTest | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [busy, setBusy] = useState<"save" | "list" | "test" | "clear" | null>(null);
  const confirm = useConfirm();

  const {
    data: settings,
    setData: setSettings,
    loading,
    reload,
  } = useAsyncResource<AdminSettings>(
    () => adminApi.settings(),
    [],
    {
      errorFallback: "Не удалось загрузить подключение",
      onError,
      onSuccess: (next) => {
        setPath(next.model_path);
        setModel(next.model_name);
      },
    },
  );

  const visibleModels = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((item) =>
      `${item.id} ${item.owned_by}`.toLowerCase().includes(needle),
    );
  }, [modelQuery, models]);

  const urlError = validateUrl(path);
  const modelError = !model.trim() ? "Укажите имя модели" : null;
  const isDirty = Boolean(
    settings &&
      (path.trim() !== settings.model_path ||
        model.trim() !== settings.model_name ||
        apiKey.trim().length > 0),
  );

  function resetDraft() {
    if (!settings) return;
    setPath(settings.model_path);
    setModel(settings.model_name);
    setApiKey("");
    setSavedNotice(false);
  }

  function probePayload() {
    return {
      model_path: path.trim(),
      model_name: model.trim(),
      ...(apiKey.trim() ? { model_api_key: apiKey.trim() } : {}),
    };
  }

  async function save() {
    if (urlError || modelError) return;
    setBusy("save");
    setSavedNotice(false);
    onError(null);
    try {
      const next = await adminApi.saveSettings({
        model_path: path.trim(),
        model_name: model.trim(),
        ...(apiKey.trim() ? { model_api_key: apiKey.trim() } : {}),
      });
      setSettings(next);
      setPath(next.model_path);
      setModel(next.model_name);
      setApiKey("");
      setSavedNotice(true);
      onSaved?.();
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось сохранить подключение"));
    } finally {
      setBusy(null);
    }
  }

  async function clearKey() {
    const ok = await confirm({
      title: "Очистить API-ключ?",
      eyebrow: "Подключение",
      message: "Сохранённый ключ будет удалён. Потребуется задать новый для запросов к модели.",
      confirmLabel: "Очистить",
      danger: true,
    });
    if (!ok) return;
    setBusy("clear");
    setSavedNotice(false);
    onError(null);
    try {
      const next = await adminApi.saveSettings({ clear_api_key: true });
      setSettings(next);
      setPath(next.model_path);
      setModel(next.model_name);
      setApiKey("");
      setSavedNotice(true);
      onSaved?.();
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось очистить API-ключ"));
    } finally {
      setBusy(null);
    }
  }

  async function loadModels() {
    if (urlError) return;
    setBusy("list");
    onError(null);
    try {
      setModels(await adminApi.models(probePayload()));
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось получить список моделей"));
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    if (urlError || modelError) return;
    setBusy("test");
    onError(null);
    setTest(null);
    try {
      setTest(await adminApi.testModel(probePayload()));
    } catch (err) {
      onError(getErrorMessage(err, "Тест модели не прошёл"));
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="admin-stack">
        <SkeletonRows count={3} />
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="admin-empty-state">
        <p className="admin-empty-title">Настройки подключения недоступны</p>
        <Button variant="secondary" size="sm" onClick={reload}>
          <IconRefresh size={14} />
          <span>Повторить</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="admin-stack">
      <div className="admin-form-grid">
        <label className="admin-field">
          <span>Адрес OpenAI-совместимого API</span>
          <Input
            value={path}
            aria-invalid={Boolean(urlError)}
            onChange={(event) => {
              setPath(event.target.value);
              setSavedNotice(false);
            }}
            placeholder="https://openrouter.ai/api/v1"
          />
          {urlError ? <span className="admin-field-error">{urlError}</span> : null}
        </label>

        <div className="admin-field">
          <div className="admin-field-head">
            <label htmlFor="admin-api-key">API-ключ</label>
            {settings.has_api_key ? (
              <button
                type="button"
                className="admin-inline-danger-btn"
                onClick={() => void clearKey()}
                disabled={busy !== null}
              >
                <IconTrash size={12} />
                <span>Очистить</span>
              </button>
            ) : null}
          </div>
          <PasswordInput
            id="admin-api-key"
            value={apiKey}
            onChange={(event) => {
              setApiKey(event.target.value);
              setSavedNotice(false);
            }}
            placeholder={
              settings.has_api_key
                ? `Сохранён (${settings.model_api_key_masked})`
                : "Ключ не задан"
            }
          />
        </div>

        <label className="admin-field admin-field-full">
          <span>Модель</span>
          <Input
            value={model}
            aria-invalid={Boolean(modelError)}
            onChange={(event) => {
              setModel(event.target.value);
              setSavedNotice(false);
            }}
            placeholder="provider/model-name"
          />
          {modelError ? <span className="admin-field-error">{modelError}</span> : null}
        </label>
      </div>

      {isDirty ? (
        <div className="admin-dirty-bar" role="status">
          <span>Есть несохранённые изменения</span>
          <div className="admin-dirty-actions">
            <Button variant="ghost" size="sm" onClick={resetDraft} disabled={busy !== null}>
              Сбросить
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void save()}
              disabled={busy !== null || Boolean(urlError || modelError)}
            >
              {busy === "save" ? "Сохраняю…" : "Сохранить"}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="admin-actions">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadModels()}
          disabled={busy !== null || Boolean(urlError)}
        >
          {busy === "list" ? "Загружаю…" : "Список моделей"}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void runTest()}
          disabled={busy !== null || Boolean(urlError || modelError)}
        >
          {busy === "test" ? "Проверяю…" : "Тест модели"}
        </Button>
        {savedNotice && !isDirty ? (
          <span className="admin-saved-pill" role="status">
            Сохранено
          </span>
        ) : null}
      </div>

      {test ? (
        <div
          className={test.ok ? "admin-test-card" : "admin-panel-error"}
          role={test.ok ? "status" : "alert"}
        >
          {test.ok ? (
            <>
              <div className="admin-test-head">
                <strong>Модель ответила за {test.latency_ms} мс</strong>
                {test.total_tokens ? (
                  <span className="admin-td-num">
                    {formatNumber(test.total_tokens)} токенов
                  </span>
                ) : null}
              </div>
              <p>{test.reply || "Пустой ответ, но запрос прошёл."}</p>
            </>
          ) : (
            <span>
              Проверка модели {test.model} не прошла ({test.latency_ms} мс)
              {test.reply ? `: ${test.reply}` : ""}
            </span>
          )}
        </div>
      ) : null}

      {models.length > 0 ? (
        <div className="admin-models">
          <div className="admin-models-head">
            <input
              className="admin-search"
              value={modelQuery}
              onChange={(event) => setModelQuery(event.target.value)}
              placeholder="Найти модель…"
              aria-label="Поиск моделей"
            />
            <span className="admin-count-pill">{visibleModels.length}</span>
          </div>
          {visibleModels.length === 0 ? (
            <p className="admin-empty">Модели не найдены</p>
          ) : (
            <ul className="admin-model-list">
              {visibleModels.map((item) => {
                const active = item.id === model;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`admin-model-row${active ? " is-active" : ""}`}
                      onClick={() => {
                        setModel(item.id);
                        setSavedNotice(false);
                      }}
                    >
                      <span className="admin-model-id">{item.id}</span>
                      {item.owned_by ? (
                        <span className="admin-model-owner">{item.owned_by}</span>
                      ) : null}
                      {active ? (
                        <span className="admin-model-check" aria-hidden="true">
                          <IconCheck size={15} />
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
