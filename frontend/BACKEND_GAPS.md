# Бэкенд-долг и контракты для фронтенда (`BACKEND_GAPS.md`)

Инженерный handoff для разработки `backend/` по итогам аудита и рефакторинга `frontend/` (Waves 1–4). Все пути, номера строк и имена схем проверены по живому коду `backend/app/**` и `frontend/src/**`.

## Сводка приоритетов

| ID | Приоритет | Эндпоинт / файл бэкенда | Что сейчас делает фронтенд | Оценка |
|---|---|---|---|---|
| P0-1 | P0 | `backend/app/services/admin.py:11-36` (`AdminUserPublic`) | Считает `activeCount = Math.max(0, chat_count - deleted_chat_count)` | 15 мин |
| P0-2 | P0 | `backend/app/api/routers/auth.py:109-139` (`POST /api/auth/signout`) | Глушит `AUTH_EXPIRED_EVENT` во время выхода через `signingOutRef` | 30 мин |
| P0-3 | P0 | `backend/app/core/runtime.py:100-117`, `backend/app/services/provider.py:21-70` | Хранение ключа, валидация URL на клиенте; нет флага усечения `500` моделей | 1–2 ч |
| P0-4 | P0 | `backend/app/core/runtime.py:22`, `backend/app/services/generation.py:52-57` | Работает только с single-worker процессом | 0.5–1 день |
| P0-5 | P0 | `backend/app/services/messages.py:208,217` (`align_cancelled_turn`) | Синхронизируется с `GET /api/chats/{id}`, но получает уже продублированный ответ из БД | 5 мин |
| P1-1 | P1 | `backend/app/services/admin.py:11-36`, `schemas/admin.py:9-19` | Показывает `created_at` и счётчики чатов | 15 мин |
| P1-2 | P1 | `backend/app/core/runtime.py:14-20`, `schemas/admin.py:32-47`, `agent/graph.py:23-35` | Поле `System Prompt` не рисуем | 30–60 мин |
| P1-3 | P1 | `backend/app/schemas/chat.py:56-77`, `api/routers/chat.py`, `services/usage.py:20-24` | `ContextRing` оценивает по тексту (кириллица `len/2.6`, латиница `len/4`) против дефолта `40 000` | 1–2 ч |
| P1-4 | P1 | `backend/app/services/usage.py:101-204` (`GET /api/admin/usage`) | Показывает агрегаты без фильтра дат | 2–3 ч |
| P1-5 | P1 | `backend/app/api/routers/chats.py:52-58,112-144`, `admin.py:86-104` | Загружает полные списки без пагинации | 1–2 ч |
| P1-6 | P1 | `backend/app/schemas/chat.py:71-77` (`GET /api/config`) | Имя активной модели обычным пользователям не показываем | 10 мин |
| P2-1 | P2 | `backend/app/api/routers/health.py:15-29` (`GET /api/health`) | Типизирует `HealthSnapshot` вручную в `types/system.ts` | 10 мин |
| P2-2 | P2 | `backend/app/api/routers/{admin,chat,chats}.py` | — (чистка бэкенда) | 10 мин |
| P2-3 | P2 | `backend/app/api/routers/chats.py:61-92`, `services/messages.py:139-182` | Поиск открывает чат целиком без скролла к сообщению | 30 мин |
| P2-4 | P2 | `docker-compose.yml:45-47` | При смене `package-lock.json` нужен ручной `npm ci` в контейнере | 5 мин |

---

## P0 — Безопасность, контракты и прод-риски

### P0-1. Неоднозначная семантика `AdminUserPublic.chat_count`

- **Что сейчас на бэке:** `list_users_for_admin` (`backend/app/services/admin.py:11-20`) считает `func.count(Chat.id)` как `chat_count` (**все** чаты: активные + архив), и отдельно возвращает `deleted_chat_count` (подмножество архива). В старом UI это приводило к двойному счёту (`5 чатов +2 архив` для 5 всего).
- **Как сейчас закрыто на фронте:** `frontend/src/features/admin/ArchiveUsersTable.tsx:91,122-130` вычитает `activeCount = Math.max(0, user.chat_count - user.deleted_chat_count)` и показывает `Всего: {user.chat_count}` в `title`.
- **Что сделать на бэке:** либо явно перевести `chat_count` на подсчёт только активных чатов (`deleted_at IS NULL`), либо добавить `active_chat_count: int` в `AdminUserPublic` (`backend/app/schemas/admin.py:9-19`).

### P0-2. `POST /api/auth/signout` игнорирует Bearer и разлогинивает все устройства

- **Что сейчас на бэке:** `signout` (`backend/app/api/routers/auth.py:109-139`) читает токен только из `request.cookies` (хотя `get_current_user` в `backend/app/api/deps.py:32` принимает и `Authorization: Bearer`), а затем инкрементирует `user.token_version` (`auth.py:130`), инвалидируя **все** активные сессии пользователя на других устройствах/вкладках.
- **Как сейчас закрыто на фронте:** `frontend/src/api/client.ts:8-13,50-55` исключает `/api/auth/signout` из `AUTH_EXPIRED_EVENT`, а `frontend/src/features/auth/AuthGate.tsx:65-67` игнорирует `401` во время выхода через `signingOutRef.current`.
- **Что сделать на бэке:** извлекать токен так же, как в `deps.py:32` (Bearer → cookie); по умолчанию отзывать только текущий `jti` через `revoke_token`, а `token_version += 1` вынести в отдельный `POST /api/auth/signout-all` (или флаг `all_devices: bool = False`).

### P0-3. API-ключ в открытом виде, SSRF и молчаливое усечение списка моделей

- **Что сейчас на бэке:**
  - `save_runtime_overrides` (`backend/app/core/runtime.py:100-117`) сохраняет `model_api_key` в таблице `app_settings` в открытом виде (маскирование `mask_api_key` делается только при отдаче ответа в `admin.py:52`).
  - `_normalize_model_path` (`backend/app/api/routers/admin.py:59-63`) и `_open` (`backend/app/services/provider.py:21-30`) принимают произвольный `http://` / `https://` URL без фильтрации внутренних/link-local адресов (`169.254.169.254`, `10.0.0.0/8` и т. д. — SSRF через `/api/admin/models` и `/api/admin/models/test`).
  - `list_provider_models` (`backend/app/services/provider.py:67-68`) молча обрывает список на `500` элементах (`if len(models) >= 500: break`) без признака усечения в ответе.
- **Как сейчас закрыто на фронте:** строгая клиентская проверка `new URL(...)` в `frontend/src/features/admin/ConnectionSection.tsx` (UX-валидация, не защита от SSRF); при >500 моделях UI не знает об усечении.
- **Что сделать на бэке:** шифровать `model_api_key` at rest (Fernet / KMS через env-ключ); добавить opt-in/allowlist на приватные IP для `model_path` (сохранив `localhost` / `host.docker.internal` для локальных моделей в dev); возвращать обёртку или заголовок `X-Models-Truncated: true` при срабатывании лимита `500`.

### P0-4. In-memory состояние ломает запуск с `workers > 1`

- **Что сейчас на бэке:** оверрайды настроек `_overrides: dict[str, str]` (`backend/app/core/runtime.py:22`) и активные генерации `GenerationHub` (`backend/app/services/generation.py:52-57`) живут в памяти одного процесса uvicorn. При `workers > 1` изменение настроек админом и переподключение к `/api/chats/{id}/stream` или `/stop` рассинхронизируются между воркерами.
- **Как сейчас закрыто на фронте:** рассчитывает на единый процесс бэкенда.
- **Что сделать на бэке:** для горизонтального масштабирования вынести pub/sub и реестр генераций в Redis (или Postgres `LISTEN/NOTIFY`) и перечитывать `app_settings` по версии/сигналу вместо локального `_overrides`.

### P0-5. Отмена генерации до первых токенов дублирует предыдущий ответ ассистента

- **Что сейчас на бэке:** `align_cancelled_turn` (`backend/app/services/messages.py:208,217`) вычисляет новые сообщения текущего хода `extras = current[len(previous_messages):]`, но на строке `:217` вызывает `reply = partial_reply.strip() or last_ai_text(current)` вместо `last_ai_text(extras)`. Если пользователь нажал «Остановить генерацию» до прихода первого чанка (`partial_reply == ""`), `last_ai_text(current)` находит ответ ассистента из **предыдущего** хода и сохраняет его повторно в чекпоинт и БД как ответ на отменённый промпт (воспроизведено в живом E2E-тесте).
- **Как сейчас закрыто на фронте:** фронт корректно останавливает стрим и синхронизируется с `GET /api/chats/{id}`, но получает уже продублированное сообщение из БД бэкенда.
- **Что сделать на бэке:** заменить `last_ai_text(current)` на `last_ai_text(extras)` в `backend/app/services/messages.py:217` (фикс в 1 слово, 5 мин).

---

## P1 — Фичи UI и масштабируемость

### P1-1. Последняя активность пользователя (`last_active_at`)

- **Что сейчас на бэке:** `AdminUserPublic` (`backend/app/schemas/admin.py:9-19`) возвращает `created_at`, `chat_count`, `deleted_chat_count`, но без времени последней активности.
- **Как сейчас закрыто на фронте:** `frontend/src/features/admin/ArchiveUsersTable.tsx:119-131` показывает дату регистрации и счётчики чатов; время обновления видно только после перехода в список чатов пользователя.
- **Что сделать на бэке:** в `list_users_for_admin` (`backend/app/services/admin.py:11-24`) добавить `func.max(Chat.updated_at).label("last_active_at")` и поле `last_active_at: datetime | None = None` в `AdminUserPublic`.

### P1-2. Редактируемый `System Prompt` в настройках админки

- **Что сейчас на бэке:** `system_prompt` отсутствует в `RUNTIME_KEYS` (`backend/app/core/runtime.py:14-20`), `AdminSettingsPublic` / `AdminSettingsUpdate` (`backend/app/schemas/admin.py:32-47`) и `build_graph` (`backend/app/agent/graph.py:23-35`).
- **Как сейчас закрыто на фронте:** фейковое поле без сохранения не рисуется.
- **Что сделать на бэке:** добавить `system_prompt: str = ""` в `Settings` / `RUNTIME_KEYS` / `AdminSettings*`, подставлять `SystemMessage(content=system_prompt)` перед `state["messages"]` в `agent()` (`backend/app/agent/graph.py:33-35`) и пересобирать граф при обновлении ключа в `admin_update_settings` (`backend/app/api/routers/admin.py:200-203`).

### P1-3. Реальный размер контекстного окна и точные токены текущего чата

- **Что сейчас на бэке:**
  - `PublicConfig` (`backend/app/schemas/chat.py:71-77`) и `AdminSettingsPublic` не отдают `model_context_window`; `list_provider_models` (`backend/app/services/provider.py:58-66`) отбрасывает `context_length` провайдера.
  - `ChatDetail` (`backend/app/schemas/chat.py:56-59`) и SSE-событие `{"type": "done"}` (`backend/app/services/generation.py:227,256`) не возвращают `prompt_tokens` / `completion_tokens` / `total_tokens` — данные пишутся только в таблицу `token_usage`.
  - `estimate_tokens` (`backend/app/services/usage.py:20-24`) считает `ceil(len / 4)` для любого языка, заметно занижая оценку для кириллицы.
- **Как сейчас закрыто на фронте:** `frontend/src/features/chat/lib/contextEstimate.ts:5,19-27` использует дефолт `DEFAULT_CONTEXT_WINDOW_TOKENS = 40_000` и кириллическую эвристику `otherCount / 4 + cyrillicCount / 2.6`, честно помечая число как `~оценка` в `ContextRing.tsx`.
- **Что сделать на бэке:**
  - добавить опциональный `model_context_window: int` в `PublicConfig` и `AdminSettings*` (и прокидывать `context_length: int | None` из `/models` провайдера);
  - возвращать `last_prompt_tokens: int | None = None` / `context_tokens: int | None = None` в `ChatDetail` и в SSE-событии `done`;
  - по возможности выровнять `estimate_tokens` в `usage.py:20-24` с кириллической формулой фронта (или использовать `tiktoken`).

### P1-4. Масштабируемость `GET /api/admin/usage`

- **Что сейчас на бэке:** `collect_usage_for_admin` (`backend/app/services/usage.py:101-204`) выгружает **все** строки таблиц `TokenUsage`, `Chat`, `Message` и `User` в память Python (`lines 113-114, 153, 187`) при каждом открытии вкладки «Использование», без фильтров по датам.
- **Как сейчас закрыто на фронте:** `frontend/src/features/admin/UsageSection.tsx` отображает готовый снимок (включая `provider_tokens` и `estimated_tokens`, добавленные на `lines 176-179`).
- **Что сделать на бэке:** заменить выгрузку таблиц на SQL-агрегацию (`GROUP BY user_id` по `token_usage` + `LEFT JOIN chats`), перенести расчёт fallback-оценки для старых чатов без `token_usage` в разовую миграцию/джобу и добавить query-параметры `from` / `to` (период).

### P1-5. Пагинация / лимиты на списочных эндпоинтах

- **Что сейчас на бэке:** нет `limit` / `offset` / cursor на:
  - `GET /api/chats` (`backend/app/api/routers/chats.py:52-58`),
  - `GET /api/chats/{chat_id}` (возвращает все `messages` сразу, `chats.py:112-144`),
  - `GET /api/admin/users` (`backend/app/api/routers/admin.py:86-91`),
  - `GET /api/admin/users/{user_id}/chats` (`admin.py:94-104`).
- **Как сейчас закрыто на фронте:** отображаются полные массивы; для текущих объёмов работает быстро, но на тысячах сообщений/пользователей вырастет payload и время рендера.
- **Что сделать на бэке:** добавить опциональные `limit` и `cursor` (обратно совместимо) для перечисленных эндпоинтов.

### P1-6. Имя активной модели для обычного пользователя

- **Что сейчас на бэке:** `model_name` доступен только администратору в `GET /api/admin/settings` (`backend/app/api/routers/admin.py:167-171`).
- **Как сейчас закрыто на фронте:** обычный пользователь не вызывает админские ручки и не видит имя модели.
- **Что сделать на бэке:** если понадобится бейдж модели в чате/композере — добавить `model_name: str` в `PublicConfig` (`backend/app/schemas/chat.py:71-77`).

---

## P2 — OpenAPI, DX и мелкая чистка

### P2-1. Типизированный `response_model` для `GET /api/health`

- **Что сейчас на бэке:** `health_check` (`backend/app/api/routers/health.py:15-29`) возвращает сырой `dict[str, object]` без Pydantic `response_model`, поэтому в `/openapi.json` нет строгой схемы.
- **Как сейчас закрыто на фронте:** `HealthSnapshot` поддерживается вручную в `frontend/src/types/system.ts:3-9`, а `frontend/src/features/settings/ServicesTab.tsx` проверяет `ok`, `db`, `graph`, `checkpointer`, `model`.
- **Что сделать на бэке:** объявить `HealthResponse(BaseModel)` (`ok: bool`, `db: str`, `graph: Literal["ok", "missing"]`, `checkpointer: Literal["ok", "missing"]`, `model: str`) и указать `response_model=HealthResponse` (открывает дорогу к автогенерации типов через `openapi-typescript`).

### P2-2. Дублирование `_hub` / `_graph` и тень имени `status`

- **Что сейчас на бэке:** хелперы `_hub(request)` продублированы в 3 роутерах (`admin.py:41`, `chat.py:22`, `chats.py:45`), `_graph(request)` — в 2 (`chat.py:29`, `chats.py:38`). В `chat.py:119` локальная переменная `status = 404 ...` затеняет импортируемый из FastAPI модуль `status`.
- **Как сейчас закрыто на фронте:** не влияет.
- **Что сделать на бэке:** вынести `get_generation_hub` и `get_graph` как `Depends(...)` в `backend/app/api/deps.py`, а `status` в `chat.py:119` переименовать в `status_code`.

### P2-3. Поиск без позиции / `seq` совпавшего сообщения

- **Что сейчас на бэке:** `search_chats` (`backend/app/api/routers/chats.py:61-92`) и `search_user_messages` (`backend/app/services/messages.py:139-182`) возвращают `message_id` и `snippet`, но без `seq` сообщения и без признака «совпадение только в заголовке» (сейчас при `message is None` подставляется `chat.id` в `message_id` и `"user"` в `role`, `chats.py:85-86`).
- **Как сейчас закрыто на фронте:** клик по результату поиска просто открывает чат внизу списка сообщений.
- **Что сделать на бэке:** сделать `message_id: uuid.UUID | None` и `role: Literal["user", "bot"] | None` и добавить `message_seq: int | None` (для точного скролла и подсветки сообщения в длинных чатах).

### P2-4. Dev-эргономика `docker-compose.yml` для `frontend_node_modules`

- **Что сейчас на бэке / инфре:** в `docker-compose.yml:45-47` смонтирован named volume `frontend_node_modules:/app/node_modules`. После добавления новых пакетов в `frontend/package-lock.json` (например, `marked`, `@types/node`) старый volume не обновляется автоматически при `docker compose up`.
- **Как сейчас закрыто на фронте:** локальная сборка/тесты работают; в Docker нужен ручной `docker compose exec frontend npm ci` (или пересоздание volume).
- **Что сделать:** добавить в README/Makefile короткую команду синка или entrypoint-проверку `lockfile`-хэша перед запуском `vite`.
