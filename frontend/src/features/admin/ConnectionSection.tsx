/** Admin OpenAI-compatible provider settings, live test, and searchable model picker. */

import { useEffect, useMemo, useState } from "react";
import { adminApi } from "../../api/endpoints";
import type {
  AdminModel,
  AdminModelTest,
  AdminSettings,
} from "../../domain/chatTypes";
import { IconCheck } from "../../shared/icons";
import { errorText, formatTokens } from "./adminFormat";

type Props = {
  onError: (value: string | null) => void;
};

export function ConnectionSection({ onError }: Props) {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [path, setPath] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<AdminModel[]>([]);
  const [modelQuery, setModelQuery] = useState("");
  const [test, setTest] = useState<AdminModelTest | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [busy, setBusy] = useState<"save" | "list" | "test" | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    onError(null);
    void adminApi
      .settings()
      .then((next) => {
        if (cancelled) return;
        setSettings(next);
        setPath(next.model_path);
        setModel(next.model_name);
      })
      .catch((err) => {
        if (!cancelled) onError(errorText(err, "Не удалось загрузить подключение"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  const visibleModels = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((item) =>
      `${item.id} ${item.owned_by}`.toLowerCase().includes(needle),
    );
  }, [modelQuery, models]);

  function probePayload() {
    return {
      model_path: path.trim(),
      model_name: model.trim(),
      ...(apiKey.trim() ? { model_api_key: apiKey.trim() } : {}),
    };
  }

  async function save() {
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
      setApiKey("");
      setSavedNotice(true);
    } catch (err) {
      onError(errorText(err, "Не удалось сохранить подключение"));
    } finally {
      setBusy(null);
    }
  }

  async function loadModels() {
    setBusy("list");
    onError(null);
    try {
      setModels(await adminApi.models(probePayload()));
    } catch (err) {
      onError(errorText(err, "Не удалось получить список моделей"));
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    setBusy("test");
    onError(null);
    setTest(null);
    try {
      setTest(await adminApi.testModel(probePayload()));
    } catch (err) {
      onError(errorText(err, "Тест модели не прошёл"));
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <p className="admin-empty">Загружаю подключение…</p>;
  if (!settings) return <p className="admin-empty">Настройки подключения недоступны</p>;

  return (
    <div className="admin-stack admin-form-shell">
      <div className="admin-form-grid">
        <label className="admin-field">
          <span>Адрес OpenAI-совместимого API</span>
          <input
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
              setSavedNotice(false);
            }}
            placeholder="https://openrouter.ai/api/v1"
          />
        </label>
        <label className="admin-field">
          <span>API-ключ</span>
          <input
            type="password"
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
        </label>
        <label className="admin-field admin-field-full">
          <span>Модель</span>
          <input
            value={model}
            onChange={(event) => {
              setModel(event.target.value);
              setSavedNotice(false);
            }}
            placeholder="provider/model-name"
          />
        </label>
      </div>

      <div className="admin-actions">
        <button
          type="button"
          className="admin-primary-btn"
          onClick={() => void save()}
          disabled={busy !== null}
        >
          {busy === "save" ? "Сохраняю…" : "Сохранить"}
        </button>
        <button
          type="button"
          className="admin-ghost-btn"
          onClick={() => void loadModels()}
          disabled={busy !== null}
        >
          {busy === "list" ? "Загружаю…" : "Список моделей"}
        </button>
        <button
          type="button"
          className="admin-ghost-btn"
          onClick={() => void runTest()}
          disabled={busy !== null}
        >
          {busy === "test" ? "Проверяю…" : "Тест модели"}
        </button>
        {savedNotice ? (
          <span className="admin-saved-pill" role="status">
            Сохранено
          </span>
        ) : null}
      </div>

      {test ? (
        <div className="admin-test-card" role="status">
          <div className="admin-test-head">
            <strong>Модель ответила за {test.latency_ms} мс</strong>
            {test.total_tokens ? (
              <span className="admin-td-num">
                {formatTokens(test.total_tokens)} токенов
              </span>
            ) : null}
          </div>
          <p>{test.reply || "Пустой ответ, но запрос прошёл."}</p>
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
        </div>
      ) : null}
    </div>
  );
}
