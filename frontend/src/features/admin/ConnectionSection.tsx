/** Admin OpenAI-compatible provider settings: PasswordInput, clear key, validation, isDirty bar. */

import { useCallback, useMemo, useState } from "react";
import { adminApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { formatNumber } from "../../core/format";
import { Button } from "../../shared/ui/Button";
import { useConfirm } from "../../shared/ui/ConfirmModal";
import { IconCheck, IconTrash } from "../../shared/ui/icons";
import { Input, PasswordInput } from "../../shared/ui/Input";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type {
  AdminModel,
  AdminModelTest,
  AdminSettings,
} from "../../types/admin";
import { AdminEmptyState, DirtySaveBar } from "./AdminPrimitives";
import { useAdminSettings } from "./useAdminSettings";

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
  const [contextWindow, setContextWindow] = useState("40000");
  const [models, setModels] = useState<AdminModel[]>([]);
  const [modelsTruncated, setModelsTruncated] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [test, setTest] = useState<AdminModelTest | null>(null);
  const [busy, setBusy] = useState<"save" | "list" | "test" | "clear" | null>(null);
  const confirm = useConfirm();

  const hydrate = useCallback((next: AdminSettings) => {
    setPath(next.model_path);
    setModel(next.model_name);
    setApiKey("");
    setContextWindow(String(next.model_context_window || 40000));
  }, []);

  const {
    settings,
    loading,
    reload,
    savedNotice,
    clearSavedNotice,
    saveSettings,
  } = useAdminSettings({
    errorFallback: "Не удалось загрузить подключение",
    onError,
    onHydrate: hydrate,
    onSaved,
  });

  const visibleModels = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((item) =>
      `${item.id} ${item.owned_by}`.toLowerCase().includes(needle),
    );
  }, [modelQuery, models]);

  const urlError = validateUrl(path);
  const modelError = !model.trim() ? "Укажите имя модели" : null;
  const contextValue = Number(contextWindow);
  const contextError =
    !Number.isInteger(contextValue) || contextValue < 1
      ? "Укажите размер окна контекста"
      : null;
  const isDirty = Boolean(
    settings &&
      (path.trim() !== settings.model_path ||
        model.trim() !== settings.model_name ||
        apiKey.trim().length > 0 ||
        contextWindow.trim() !== String(settings.model_context_window || 40000)),
  );

  function resetDraft() {
    if (!settings) return;
    hydrate(settings);
    clearSavedNotice();
  }

  function probePayload() {
    return {
      model_path: path.trim(),
      model_name: model.trim(),
      ...(apiKey.trim() ? { model_api_key: apiKey.trim() } : {}),
    };
  }

  async function save() {
    if (urlError || modelError || contextError) return;
    setBusy("save");
    try {
      await saveSettings(
        {
          model_path: path.trim(),
          model_name: model.trim(),
          model_context_window: contextValue,
          ...(apiKey.trim() ? { model_api_key: apiKey.trim() } : {}),
        },
        "Не удалось сохранить подключение",
      );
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
    try {
      await saveSettings({ clear_api_key: true }, "Не удалось очистить API-ключ");
    } finally {
      setBusy(null);
    }
  }

  async function loadModels() {
    if (urlError) return;
    setBusy("list");
    onError(null);
    try {
      const result = await adminApi.models(probePayload());
      setModels(result.models);
      setModelsTruncated(result.truncated);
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
      <AdminEmptyState
        message="Настройки подключения недоступны"
        onRetry={reload}
      />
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
              clearSavedNotice();
            }}
            placeholder="https://openrouter.ai/api/v1"
          />
          {urlError ? (
            <span className="admin-field-error">{urlError}</span>
          ) : (
            <span className="admin-note">
              Любой OpenAI-совместимый API: OpenRouter, LM Studio, Ollama, vLLM.
              Локальный сервер можно указать как http://127.0.0.1:1234/v1
            </span>
          )}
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
              clearSavedNotice();
            }}
            placeholder={
              settings.has_api_key
                ? `Сохранён (${settings.model_api_key_masked})`
                : "Для локальной модели можно не указывать"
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
              clearSavedNotice();
            }}
            placeholder="provider/model-name"
          />
          {modelError ? <span className="admin-field-error">{modelError}</span> : null}
        </label>

        <label className="admin-field">
          <span>Окно контекста, токены</span>
          <Input
            value={contextWindow}
            aria-invalid={Boolean(contextError)}
            onChange={(event) => {
              setContextWindow(event.target.value);
              clearSavedNotice();
            }}
            inputMode="numeric"
          />
          {contextError ? (
            <span className="admin-field-error">{contextError}</span>
          ) : (
            <span className="admin-note">Используется кольцом контекста в чате.</span>
          )}
        </label>
      </div>

      <DirtySaveBar
        dirty={isDirty}
        saving={busy === "save"}
        savedNotice={savedNotice}
        saveDisabled={Boolean(urlError || modelError || contextError)}
        controlsDisabled={busy !== null}
        onSave={() => void save()}
        onReset={resetDraft}
      >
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
      </DirtySaveBar>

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
          {modelsTruncated ? (
            <p className="admin-note">Список обрезан на 500 моделях. Уточните поиск у провайдера.</p>
          ) : null}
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
                        if (item.context_length) {
                          setContextWindow(String(item.context_length));
                        }
                        clearSavedNotice();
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
