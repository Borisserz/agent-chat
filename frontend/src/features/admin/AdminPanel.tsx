/** Admin desk: archive, token usage, connection, general settings, and theme. */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { adminApi } from "../../api/endpoints";
import type {
  AdminChat,
  AdminChatDetail,
  AdminModel,
  AdminModelTest,
  AdminSettings,
  AdminUsage,
  AdminUser,
} from "../../domain/chatTypes";
import {
  applyTheme,
  readThemePreference,
  saveThemePreference,
  type ThemePreference,
} from "../../shared/theme";
import { useFocusTrap } from "../../shared/useFocusTrap";

type Props = {
  open: boolean;
  onClose: () => void;
};

type Section = "archive" | "usage" | "connection" | "general" | "theme";

const SECTIONS: Array<{ id: Section; label: string; hint: string }> = [
  { id: "archive", label: "Архив чатов", hint: "История и восстановление" },
  { id: "usage", label: "Использование", hint: "Токены, включая архив" },
  { id: "connection", label: "Подключение", hint: "OpenAI-совместимый API" },
  { id: "general", label: "Общие", hint: "Регистрация и хранение" },
  { id: "theme", label: "Тема", hint: "Светлая, тёмная, система" },
];

function formatWhen(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTokens(value: number): string {
  return new Intl.NumberFormat("ru-RU").format(value);
}

function chatCountLabel(count: number): string {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return "чат";
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "чата";
  return "чатов";
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.detail : fallback;
}

export function AdminPanel({ open, onClose }: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<Section>("archive");
  const [error, setError] = useState<string | null>(null);

  useFocusTrap(dialogRef, { active: open });

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={dialogRef}
      className="admin-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="admin-panel-sheet">
        <aside className="admin-nav">
          <div className="admin-nav-brand">
            <p className="admin-panel-eyebrow">Администратор</p>
            <h2 id={titleId} className="admin-panel-title">
              Панель
            </h2>
          </div>
          <nav className="admin-nav-list" aria-label="Разделы админки">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`admin-nav-item${section === item.id ? " is-active" : ""}`}
                onClick={() => {
                  setSection(item.id);
                  setError(null);
                }}
              >
                <span>{item.label}</span>
                <small>{item.hint}</small>
              </button>
            ))}
          </nav>
        </aside>

        <div className="admin-main">
          <header className="admin-panel-head">
            <div>
              <p className="admin-panel-eyebrow">
                {SECTIONS.find((item) => item.id === section)?.hint}
              </p>
              <h3 className="admin-main-title">
                {SECTIONS.find((item) => item.id === section)?.label}
              </h3>
            </div>
            <button
              type="button"
              className="admin-panel-x"
              onClick={onClose}
              aria-label="Закрыть"
            >
              ×
            </button>
          </header>

          {error ? (
            <p className="admin-panel-error" role="alert">
              {error}
            </p>
          ) : null}

          {section === "archive" ? <ArchiveSection onError={setError} /> : null}
          {section === "usage" ? <UsageSection onError={setError} /> : null}
          {section === "connection" ? <ConnectionSection onError={setError} /> : null}
          {section === "general" ? <GeneralSection onError={setError} /> : null}
          {section === "theme" ? <ThemeSection /> : null}
        </div>
      </div>
    </div>
  );
}

function ArchiveSection({ onError }: { onError: (value: string | null) => void }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [chats, setChats] = useState<AdminChat[]>([]);
  const [detail, setDetail] = useState<AdminChatDetail | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingChats, setLoadingChats] = useState(false);
  const [loadingChat, setLoadingChat] = useState(false);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingUsers(true);
    onError(null);
    void adminApi
      .users()
      .then((rows) => {
        if (cancelled) return;
        setUsers(rows);
        setSelectedUserId((current) => current ?? rows[0]?.id ?? null);
      })
      .catch((err) => {
        if (!cancelled) onError(errorText(err, "Не удалось загрузить пользователей"));
      })
      .finally(() => {
        if (!cancelled) setLoadingUsers(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  useEffect(() => {
    if (!selectedUserId) {
      setChats([]);
      setDetail(null);
      setSelectedChatId(null);
      setLoadingChats(false);
      return;
    }
    let cancelled = false;
    setLoadingChats(true);
    setDetail(null);
    setSelectedChatId(null);
    void adminApi
      .userChats(selectedUserId)
      .then((rows) => {
        if (!cancelled) setChats(rows);
      })
      .catch((err) => {
        if (cancelled) return;
        setChats([]);
        onError(errorText(err, "Не удалось загрузить чаты"));
      })
      .finally(() => {
        if (!cancelled) setLoadingChats(false);
      });
    return () => {
      cancelled = true;
      setLoadingChats(false);
    };
  }, [selectedUserId, onError]);

  useEffect(() => {
    if (!selectedChatId) {
      setDetail(null);
      setLoadingChat(false);
      return;
    }
    let cancelled = false;
    setLoadingChat(true);
    void adminApi
      .chat(selectedChatId)
      .then((next) => {
        if (!cancelled) setDetail(next);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetail(null);
        onError(errorText(err, "Не удалось открыть чат"));
      })
      .finally(() => {
        if (!cancelled) setLoadingChat(false);
      });
    return () => {
      cancelled = true;
      setLoadingChat(false);
    };
  }, [selectedChatId, onError]);

  const needle = query.trim().toLowerCase();
  const visibleUsers = needle
    ? users.filter((user) =>
        `${user.name} ${user.email} ${user.role}`.toLowerCase().includes(needle),
      )
    : users;
  const selectedUser = users.find((user) => user.id === selectedUserId) ?? null;

  async function restoreSelected() {
    if (!detail?.deleted_at || restoring) return;
    setRestoring(true);
    onError(null);
    try {
      const restored = await adminApi.restore(detail.id);
      setDetail({ ...detail, deleted_at: restored.deleted_at });
      setChats((rows) =>
        rows.map((row) => (row.id === restored.id ? { ...row, deleted_at: restored.deleted_at } : row)),
      );
      if (selectedUserId) {
        const nextUsers = await adminApi.users();
        setUsers(nextUsers);
      }
    } catch (err) {
      onError(errorText(err, "Не удалось восстановить чат"));
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="admin-panel-grid">
      <section className="admin-col" aria-label="Пользователи">
        <div className="admin-col-head">
          <h3>Пользователи</h3>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Поиск…"
            aria-label="Поиск пользователей"
          />
        </div>
        {loadingUsers ? (
          <p className="admin-empty">Загружаю…</p>
        ) : visibleUsers.length === 0 ? (
          <p className="admin-empty">Никого нет</p>
        ) : (
          <ul className="admin-list">
            {visibleUsers.map((user) => (
              <li key={user.id}>
                <button
                  type="button"
                  className={`admin-row${user.id === selectedUserId ? " is-active" : ""}`}
                  onClick={() => {
                    if (user.id === selectedUserId) return;
                    setSelectedUserId(user.id);
                    setLoadingChats(true);
                    setChats([]);
                    setSelectedChatId(null);
                    setDetail(null);
                  }}
                >
                  <span className="admin-row-title">{user.name}</span>
                  <span className="admin-row-meta">
                    {user.email} · {user.role}
                  </span>
                  <span className="admin-row-meta">
                    {user.chat_count} {chatCountLabel(user.chat_count)}
                    {user.deleted_chat_count ? ` · ${user.deleted_chat_count} в архиве` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="admin-col" aria-label="Чаты пользователя">
        <div className="admin-col-head">
          <h3>{selectedUser ? selectedUser.name : "Чаты"}</h3>
        </div>
        {!selectedUserId ? (
          <p className="admin-empty">Выберите пользователя</p>
        ) : loadingChats ? (
          <p className="admin-empty">Загружаю…</p>
        ) : chats.length === 0 ? (
          <p className="admin-empty">Чатов нет</p>
        ) : (
          <ul className="admin-list">
            {chats.map((chat) => (
              <li key={chat.id}>
                <button
                  type="button"
                  className={`admin-row${chat.id === selectedChatId ? " is-active" : ""}${
                    chat.deleted_at ? " is-deleted" : ""
                  }`}
                  onClick={() => {
                    if (chat.id === selectedChatId) return;
                    setSelectedChatId(chat.id);
                    setLoadingChat(true);
                    setDetail(null);
                  }}
                >
                  <span className="admin-row-title">{chat.title}</span>
                  <span className="admin-row-meta">
                    {chat.deleted_at
                      ? `В архиве · ${formatWhen(chat.deleted_at)}`
                      : formatWhen(chat.updated_at)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="admin-col admin-col-chat" aria-label="Сообщения чата">
        <div className="admin-col-head">
          <h3>{detail?.title || "Переписка"}</h3>
          {detail?.deleted_at ? (
            <div className="admin-chat-actions">
              <span className="admin-deleted-badge">В архиве</span>
              <button
                type="button"
                className="admin-primary-btn"
                onClick={() => void restoreSelected()}
                disabled={restoring}
              >
                {restoring ? "Восстанавливаю…" : "Восстановить"}
              </button>
            </div>
          ) : null}
        </div>
        {!selectedChatId ? (
          <p className="admin-empty">Выберите чат</p>
        ) : loadingChat ? (
          <p className="admin-empty">Загружаю…</p>
        ) : !detail ? (
          <p className="admin-empty">Чат недоступен</p>
        ) : detail.messages.length === 0 ? (
          <p className="admin-empty">Сообщений нет</p>
        ) : (
          <div className="admin-thread">
            {detail.messages.map((message) => (
              <article key={message.id} className={`admin-msg is-${message.role}`}>
                <p className="admin-msg-role">
                  {message.role === "user" ? "Пользователь" : "Ассистент"}
                </p>
                <p className="admin-msg-text">{message.text}</p>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function UsageSection({ onError }: { onError: (value: string | null) => void }) {
  const [usage, setUsage] = useState<AdminUsage | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    onError(null);
    void adminApi
      .usage()
      .then((next) => {
        if (!cancelled) setUsage(next);
      })
      .catch((err) => {
        if (!cancelled) onError(errorText(err, "Не удалось загрузить использование"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  if (loading) return <p className="admin-empty">Считаю токены…</p>;
  if (!usage) return <p className="admin-empty">Данных пока нет</p>;

  const cards = [
    { label: "Всего токенов", value: usage.total_tokens, hint: "Живые и архивные чаты" },
    { label: "Входящие", value: usage.prompt_tokens, hint: "Запросы пользователей" },
    { label: "Исходящие", value: usage.completion_tokens, hint: "Ответы модели" },
    { label: "Из архива", value: usage.archived_tokens, hint: "Удалённые чаты тоже считаются" },
  ];

  return (
    <div className="admin-stack">
      <div className="admin-stat-grid">
        {cards.map((card) => (
          <article key={card.label} className="admin-stat">
            <p>{card.label}</p>
            <strong>{formatTokens(card.value)}</strong>
            <span>{card.hint}</span>
          </article>
        ))}
      </div>
      <p className="admin-note">
        Учёт идёт по токенам. Если провайдер не прислал usage, считаем оценку по тексту.
        Сейчас от провайдера: {formatTokens(usage.provider_tokens)}, оценка:{" "}
        {formatTokens(usage.estimated_tokens)}.
      </p>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Пользователь</th>
              <th>Всего</th>
              <th>Живые</th>
              <th>Архив</th>
            </tr>
          </thead>
          <tbody>
            {usage.users.length === 0 ? (
              <tr>
                <td colSpan={4}>Пока нет расхода токенов</td>
              </tr>
            ) : (
              usage.users.map((user) => (
                <tr key={user.id}>
                  <td>
                    <strong>{user.name}</strong>
                    <span>{user.email}</span>
                  </td>
                  <td>{formatTokens(user.total_tokens)}</td>
                  <td>{formatTokens(user.live_tokens)}</td>
                  <td>{formatTokens(user.archived_tokens)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ConnectionSection({ onError }: { onError: (value: string | null) => void }) {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [path, setPath] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<AdminModel[]>([]);
  const [modelQuery, setModelQuery] = useState("");
  const [test, setTest] = useState<AdminModelTest | null>(null);
  const [busy, setBusy] = useState<"save" | "list" | "test" | null>(null);

  useEffect(() => {
    let cancelled = false;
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
    onError(null);
    try {
      const next = await adminApi.saveSettings({
        model_path: path.trim(),
        model_name: model.trim(),
        ...(apiKey.trim() ? { model_api_key: apiKey.trim() } : {}),
      });
      setSettings(next);
      setApiKey("");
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

  if (!settings) return <p className="admin-empty">Загружаю подключение…</p>;

  return (
    <div className="admin-stack">
      <div className="admin-form-grid">
        <label>
          Адрес OpenAI-совместимого API
          <input
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder="https://openrouter.ai/api/v1"
          />
        </label>
        <label>
          API-ключ
          <input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={
              settings.has_api_key
                ? `Сохранён ${settings.model_api_key_masked}`
                : "Ключ не задан"
            }
          />
        </label>
        <label>
          Модель
          <input
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder="provider/model-name"
          />
        </label>
      </div>
      <div className="admin-actions">
        <button type="button" className="admin-primary-btn" onClick={() => void save()} disabled={busy !== null}>
          {busy === "save" ? "Сохраняю…" : "Сохранить"}
        </button>
        <button type="button" className="admin-ghost-btn" onClick={() => void loadModels()} disabled={busy !== null}>
          {busy === "list" ? "Загружаю…" : "Список моделей"}
        </button>
        <button type="button" className="admin-ghost-btn" onClick={() => void runTest()} disabled={busy !== null}>
          {busy === "test" ? "Проверяю…" : "Тест модели"}
        </button>
      </div>
      {test ? (
        <div className="admin-test-card" role="status">
          <strong>Модель ответила за {test.latency_ms} мс</strong>
          <p>{test.reply || "Пустой ответ, но запрос прошёл."}</p>
          {test.total_tokens ? <span>{formatTokens(test.total_tokens)} токенов</span> : null}
        </div>
      ) : null}
      {models.length > 0 ? (
        <div className="admin-models">
          <input
            value={modelQuery}
            onChange={(event) => setModelQuery(event.target.value)}
            placeholder="Найти модель…"
            aria-label="Поиск моделей"
          />
          <ul>
            {visibleModels.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={`admin-row${item.id === model ? " is-active" : ""}`}
                  onClick={() => setModel(item.id)}
                >
                  <span className="admin-row-title">{item.id}</span>
                  {item.owned_by ? <span className="admin-row-meta">{item.owned_by}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function GeneralSection({ onError }: { onError: (value: string | null) => void }) {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [signup, setSignup] = useState(true);
  const [retention, setRetention] = useState(30);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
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
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  async function save() {
    setSaving(true);
    onError(null);
    try {
      const next = await adminApi.saveSettings({
        signup_enabled: signup,
        deleted_chat_retention_days: retention,
      });
      setSettings(next);
    } catch (err) {
      onError(errorText(err, "Не удалось сохранить настройки"));
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return <p className="admin-empty">Загружаю настройки…</p>;

  return (
    <div className="admin-stack">
      <label className="admin-switch">
        <input
          type="checkbox"
          checked={signup}
          onChange={(event) => setSignup(event.target.checked)}
        />
        <span>
          <strong>Регистрация новых пользователей</strong>
          <small>Если выключить, форма создания аккаунта будет закрыта.</small>
        </span>
      </label>
      <label className="admin-field">
        Хранить архив чатов, дней
        <input
          type="number"
          min={1}
          max={3650}
          value={retention}
          onChange={(event) => setRetention(Number(event.target.value) || 1)}
        />
      </label>
      <p className="admin-note">
        Пока чат в архиве, его можно открыть и восстановить. После срока хранения он удаляется окончательно, а расход токенов остаётся в статистике.
      </p>
      <button type="button" className="admin-primary-btn" onClick={() => void save()} disabled={saving}>
        {saving ? "Сохраняю…" : "Сохранить"}
      </button>
    </div>
  );
}

function ThemeSection() {
  const [preference, setPreference] = useState<ThemePreference>(readThemePreference());
  const options: Array<{ id: ThemePreference; label: string; hint: string }> = [
    { id: "light", label: "Светлая", hint: "Белый лист и чёрный текст" },
    { id: "dark", label: "Тёмная", hint: "Графит без лишнего цвета" },
    { id: "system", label: "Как в системе", hint: "Следует настройке устройства" },
  ];

  return (
    <div className="admin-stack">
      <div className="admin-theme-grid">
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`admin-theme-card${preference === option.id ? " is-active" : ""}`}
            onClick={() => {
              setPreference(saveThemePreference(option.id));
              applyTheme(option.id);
            }}
          >
            <span className={`admin-theme-preview is-${option.id}`} />
            <strong>{option.label}</strong>
            <small>{option.hint}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
