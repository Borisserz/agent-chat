/** Admin provider connection and saved-model catalog with exclusive enable toggles. */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { adminApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { formatNumber } from "../../core/format";
import { useToast } from "../../shared/providers/ToastProvider";
import { useConfirm } from "../../shared/ui/ConfirmModal";
import {
  IconActivity,
  IconChevron,
  IconCpu,
  IconPlus,
  IconTrash,
} from "../../shared/ui/icons";
import { Input, PasswordInput } from "../../shared/ui/Input";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type {
  AdminModel,
  AdminModelTest,
  AdminSavedModel,
  AdminSettings,
} from "../../types/admin";
import { MAX_MODEL_CONTEXT_WINDOW, parseContext, parseTemperature } from "./adminFormat";
import { AdminEmptyState, AdminSearchInput, DirtySaveBar } from "./AdminPrimitives";
import { useAdminSettings } from "./useAdminSettings";

type Props = {
  onError: (value: string | null) => void;
  onSaved?: () => void;
};

function RevealButton({
  label,
  busyLabel,
  busy = false,
  disabled,
  danger = false,
  ariaLabel,
  icon,
  onClick,
}: {
  label: string;
  busyLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  danger?: boolean;
  ariaLabel?: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  const accessibleName = ariaLabel ?? label;
  return (
    <button
      type="button"
      className={`admin-reveal-btn${danger ? " is-danger" : ""}${busy ? " is-busy" : ""}`}
      aria-label={accessibleName}
      title={accessibleName}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
      <span>{busy && busyLabel ? busyLabel : label}</span>
    </button>
  );
}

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
  const [apiKey, setApiKey] = useState("");
  const [savedModels, setSavedModels] = useState<AdminSavedModel[]>([]);
  const [draftName, setDraftName] = useState("");
  const [models, setModels] = useState<AdminModel[]>([]);
  const [modelsTruncated, setModelsTruncated] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);
  const [test, setTest] = useState<AdminModelTest | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();
  const showToast = useToast();
  const hasHydratedRef = useRef(false);
  const isDirtyRef = useRef(false);

  const hydrate = useCallback((next: AdminSettings, meta?: { fromSave?: boolean }) => {
    const preserveConnectionDraft =
      !meta?.fromSave && hasHydratedRef.current && isDirtyRef.current;
    hasHydratedRef.current = true;
    if (!preserveConnectionDraft) {
      setPath(next.model_path);
      setApiKey("");
    }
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
    keepPreviousData: true,
    onError,
    onHydrate: hydrate,
    onSaved,
  });

  const loadSavedModels = useCallback(async () => {
    const rows = await adminApi.savedModels();
    setSavedModels(rows);
    return rows;
  }, []);

  useEffect(() => {
    let cancelled = false;
    void adminApi
      .savedModels()
      .then((rows) => {
        if (!cancelled) setSavedModels(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          onError(getErrorMessage(err, "Не удалось загрузить модели"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  const reloadAll = useCallback(async () => {
    await reload();
    try {
      await loadSavedModels();
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось загрузить модели"));
    }
  }, [loadSavedModels, onError, reload]);

  const savedNames = useMemo(
    () => new Set(savedModels.map((item) => item.name)),
    [savedModels],
  );

  const visibleModels = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((item) =>
      `${item.id} ${item.owned_by}`.toLowerCase().includes(needle),
    );
  }, [modelQuery, models]);

  const urlError = validateUrl(path);
  const isDirty = Boolean(
    settings &&
      (path.trim() !== settings.model_path || apiKey.trim().length > 0),
  );
  isDirtyRef.current = isDirty;

  function resetDraft() {
    if (!settings) return;
    hydrate(settings, { fromSave: true });
    clearSavedNotice();
  }

  function probePayload(modelName?: string) {
    return {
      model_path: path.trim(),
      ...(modelName ? { model_name: modelName } : {}),
      ...(apiKey.trim() ? { model_api_key: apiKey.trim() } : {}),
    };
  }

  async function saveConnection() {
    if (urlError) return;
    setBusy("save");
    try {
      await saveSettings(
        {
          model_path: path.trim(),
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
      setCatalogOpen(true);
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось получить список моделей"));
    } finally {
      setBusy(null);
    }
  }

  async function addModel(name: string, contextWindow?: number | null) {
    const trimmed = name.trim();
    if (!trimmed) {
      onError("Укажите имя модели");
      return;
    }
    setBusy(`add:${trimmed}`);
    onError(null);
    try {
      await adminApi.addSavedModel({
        name: trimmed,
        ...(contextWindow ? { context_window: contextWindow } : {}),
      });
      await loadSavedModels();
      setDraftName("");
      onSaved?.();
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось добавить модель"));
    } finally {
      setBusy(null);
    }
  }

  async function enableModel(model: AdminSavedModel) {
    if (model.enabled) return;
    setBusy(`enable:${model.id}`);
    onError(null);
    try {
      await adminApi.updateSavedModel(model.id, { enabled: true });
      await loadSavedModels();
      await reload();
      onSaved?.();
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось включить модель"));
    } finally {
      setBusy(null);
    }
  }

  async function saveContext(model: AdminSavedModel, input: HTMLInputElement) {
    const contextWindow = parseContext(input.value);
    if (contextWindow === null) {
      input.value = String(model.context_window);
      onError(
        `Окно контекста должно быть целым числом от 1 до ${formatNumber(MAX_MODEL_CONTEXT_WINDOW)}`,
      );
      return;
    }
    if (contextWindow === model.context_window) {
      input.value = String(model.context_window);
      return;
    }
    setBusy(`context:${model.id}`);
    onError(null);
    try {
      await adminApi.updateSavedModel(model.id, { context_window: contextWindow });
      await loadSavedModels();
      if (model.enabled) {
        await reload();
        onSaved?.();
      }
      showToast("Окно контекста сохранено", "ok", 2000);
    } catch (err) {
      input.value = String(model.context_window);
      onError(getErrorMessage(err, "Не удалось сохранить окно контекста"));
    } finally {
      setBusy(null);
    }
  }

  async function saveTemperature(model: AdminSavedModel, input: HTMLInputElement) {
    const temperature = parseTemperature(input.value);
    if (temperature === null) {
      input.value = String(model.temperature);
      onError("Температура должна быть числом от 0 до 2");
      return;
    }
    if (temperature === model.temperature) {
      input.value = String(model.temperature);
      return;
    }
    setBusy(`temperature:${model.id}`);
    onError(null);
    try {
      await adminApi.updateSavedModel(model.id, { temperature });
      await loadSavedModels();
      if (model.enabled) {
        await reload();
        onSaved?.();
      }
      showToast("Температура сохранена", "ok", 2000);
    } catch (err) {
      input.value = String(model.temperature);
      onError(getErrorMessage(err, "Не удалось сохранить температуру"));
    } finally {
      setBusy(null);
    }
  }

  async function removeModel(model: AdminSavedModel) {
    const ok = await confirm({
      title: "Удалить модель?",
      eyebrow: "Модели",
      message: model.enabled
        ? `«${model.name}» сейчас включена. После удаления включится другая модель из списка.`
        : `«${model.name}» будет убрана из списка.`,
      confirmLabel: "Удалить",
      danger: true,
    });
    if (!ok) return;
    setBusy(`delete:${model.id}`);
    onError(null);
    try {
      await adminApi.deleteSavedModel(model.id);
      await loadSavedModels();
      await reload();
      onSaved?.();
    } catch (err) {
      onError(getErrorMessage(err, "Не удалось удалить модель"));
    } finally {
      setBusy(null);
    }
  }

  async function runTest(modelName: string) {
    if (urlError || !modelName.trim()) return;
    setBusy("test");
    onError(null);
    setTest(null);
    try {
      setTest(await adminApi.testModel(probePayload(modelName)));
    } catch (err) {
      onError(getErrorMessage(err, "Тест модели не прошёл"));
    } finally {
      setBusy(null);
    }
  }

  async function runConnectionTest() {
    const modelName =
      savedModels.find((item) => item.enabled)?.name ?? savedModels[0]?.name ?? "";
    if (!modelName) {
      onError("Сначала добавьте модель");
      return;
    }
    await runTest(modelName);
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
        onRetry={() => void reloadAll()}
      />
    );
  }

  const enabledModel = savedModels.find((item) => item.enabled) ?? null;

  return (
    <div className="admin-stack">
      <div className="admin-connection-card">
        <div className="admin-connection-bar">
          <button
            type="button"
            className="admin-connection-toggle"
            aria-expanded={connectionOpen}
            onClick={() => setConnectionOpen((open) => !open)}
          >
            <span className="admin-connection-path">{path.trim() || "Адрес API"}</span>
            {isDirty && !connectionOpen ? (
              <span
                className="admin-dirty-dot"
                title="Есть несохранённые изменения"
                aria-label="Есть несохранённые изменения"
              />
            ) : null}
            <IconChevron size={16} />
          </button>
          <RevealButton
            label="Тест"
            busyLabel="Проверяю…"
            busy={busy === "test"}
            disabled={busy !== null || Boolean(urlError)}
            icon={<IconActivity size={15} />}
            onClick={() => void runConnectionTest()}
          />
          <RevealButton
            label="Модели"
            busyLabel="Загружаю…"
            busy={busy === "list"}
            disabled={busy !== null || Boolean(urlError)}
            icon={<IconCpu size={15} />}
            onClick={() => void loadModels()}
          />
        </div>

        {connectionOpen ? (
          <div className="admin-connection-fields">
            <label className="admin-field">
              <span>Адрес API</span>
              <Input
                value={path}
                aria-invalid={Boolean(urlError)}
                aria-describedby={urlError ? "admin-api-url-error" : undefined}
                onChange={(event) => {
                  setPath(event.target.value);
                  clearSavedNotice();
                }}
                placeholder="https://openrouter.ai/api/v1"
              />
              {urlError ? (
                <span id="admin-api-url-error" className="admin-field-error">
                  {urlError}
                </span>
              ) : null}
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

            <DirtySaveBar
              dirty={isDirty}
              saving={busy === "save"}
              savedNotice={savedNotice}
              saveDisabled={Boolean(urlError)}
              controlsDisabled={busy !== null}
              onSave={() => void saveConnection()}
              onReset={resetDraft}
            />
          </div>
        ) : null}
      </div>

      <section className="admin-saved-models">
        <div className="admin-saved-models-head">
          <div>
            <h4>Модели</h4>
            <p className="admin-note">
              Добавьте несколько моделей и включите ту, которая должна отвечать в чатах.
            </p>
          </div>
          <span className="admin-count-pill">{savedModels.length}</span>
        </div>

        {savedModels.length === 0 ? (
          <p className="admin-empty">Пока нет добавленных моделей</p>
        ) : (
          <ul className="admin-saved-model-list">
            {savedModels.map((item) => {
              const expanded = expandedModelId === item.id;
              return (
                <li key={item.id} className={item.enabled ? "is-enabled" : undefined}>
                  <div className="admin-saved-model-main">
                    <button
                      type="button"
                      className="admin-saved-model-toggle"
                      aria-expanded={expanded}
                      onClick={() => setExpandedModelId(expanded ? null : item.id)}
                    >
                      <strong>{item.name}</strong>
                      <span>
                        {formatNumber(item.context_window)} · {item.temperature}
                      </span>
                    </button>
                    <div className="admin-saved-model-actions">
                      <RevealButton
                        label="Удалить"
                        ariaLabel={
                          savedModels.length < 2
                            ? "Последнюю модель нельзя удалить"
                            : `Удалить ${item.name}`
                        }
                        danger
                        disabled={busy !== null || savedModels.length < 2}
                        icon={<IconTrash size={14} />}
                        onClick={() => void removeModel(item)}
                      />
                      <label
                        className="admin-toggle"
                        title={
                          item.enabled
                            ? "Включённую модель нельзя выключить: сначала включите другую"
                            : `Включить ${item.name}`
                        }
                      >
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={`Включить ${item.name}`}
                          checked={item.enabled}
                          disabled={busy !== null || item.enabled}
                          onChange={() => void enableModel(item)}
                        />
                        <span className="admin-toggle-track" aria-hidden="true" />
                      </label>
                    </div>
                  </div>
                  {expanded ? (
                    <div className="admin-saved-model-params">
                      <label className="admin-saved-model-context">
                        <span>Контекст</span>
                        <input
                          key={`${item.id}-${item.context_window}`}
                          defaultValue={String(item.context_window)}
                          inputMode="numeric"
                          aria-label={`Окно контекста ${item.name}`}
                          disabled={busy !== null}
                          onBlur={(event) => void saveContext(item, event.target)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") event.currentTarget.blur();
                          }}
                        />
                      </label>
                      <label className="admin-saved-model-context">
                        <span>Температура</span>
                        <input
                          key={`${item.id}-${item.temperature}`}
                          defaultValue={String(item.temperature)}
                          inputMode="decimal"
                          aria-label={`Температура ${item.name}`}
                          disabled={busy !== null}
                          onBlur={(event) => void saveTemperature(item, event.target)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") event.currentTarget.blur();
                          }}
                        />
                      </label>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <div className="admin-saved-model-add">
          <Input
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (busy === null && draftName.trim()) {
                  void addModel(draftName);
                }
              }
            }}
            placeholder="Имя модели"
            aria-label="Имя новой модели"
          />
          <RevealButton
            label="Добавить"
            busyLabel="Добавляю…"
            busy={Boolean(busy?.startsWith("add:"))}
            disabled={busy !== null || !draftName.trim()}
            icon={<IconPlus size={15} />}
            onClick={() => void addModel(draftName)}
          />
        </div>
      </section>

      {test ? (
        <div
          className={test.ok ? "admin-test-card" : "admin-panel-error"}
          role={test.ok ? "status" : "alert"}
        >
          {test.ok ? (
            <div className="admin-test-head">
              <strong>Модель доступна</strong>
              <span className="admin-td-num">
                {test.model} · {test.latency_ms} мс
              </span>
            </div>
          ) : (
            <span>
              Проверка модели {test.model} не прошла ({test.latency_ms} мс)
              {test.reply ? `: ${test.reply}` : ""}
            </span>
          )}
        </div>
      ) : enabledModel ? (
        <p className="admin-note">Сейчас включена модель {enabledModel.name}.</p>
      ) : null}

      {catalogOpen && models.length > 0 ? (
        <div className="admin-models">
          <div className="admin-models-head">
            <AdminSearchInput
              value={modelQuery}
              onChange={setModelQuery}
              placeholder="Найти модель…"
              ariaLabel="Поиск моделей"
              clearLabel="Сбросить поиск"
              compact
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
                const alreadySaved = savedNames.has(item.id);
                return (
                  <li key={item.id}>
                    <div className={`admin-model-row${alreadySaved ? " is-active" : ""}`}>
                      <span className="admin-model-id">{item.id}</span>
                      {item.owned_by ? (
                        <span className="admin-model-owner">{item.owned_by}</span>
                      ) : null}
                      {alreadySaved ? (
                        <span className="admin-model-added">Добавлена</span>
                      ) : (
                        <RevealButton
                          label="Добавить"
                          busyLabel="Добавляю…"
                          busy={busy === `add:${item.id}`}
                          disabled={busy !== null}
                          icon={<IconPlus size={14} />}
                          onClick={() => void addModel(item.id, item.context_length)}
                        />
                      )}
                    </div>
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
