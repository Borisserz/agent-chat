# Agent Chat — Minimal Chat + Auth Base

Веб-интерфейс (React 19 + TypeScript + Vite) и бэкенд-каркас на **FastAPI + PostgreSQL + SQLAlchemy 2.0 (async) + Alembic** с гибридной JWT-авторизацией (`HttpOnly` cookie + `Bearer`) и хешированием паролей через **Argon2** (`pwdlib`).

Минимальное рабочее ядро с чат-агентом на **LangChain / LangGraph** (`POST /api/chat`).

## 1. Единый `.env` и запуск в Docker

Во всём проекте используется **один корневой `.env`** (шаблон [`.env.example`](.env.example)): из него читают Docker Compose, FastAPI и Vite.

Перед стартом заполни `MODEL_NAME`, `MODEL_PATH` и `MODEL_API_KEY` в `.env`. Поддержка изображений активной моделью определяется автоматически через `/models` провайдера (`MODEL_SUPPORTS_VISION=auto`, либо явно `true`/`false`).

```bash
cp .env.example .env
docker compose up -d --build
```

- Фронт: `http://localhost:5173`
- Swagger UI: `http://127.0.0.1:8000/docs`
- Healthcheck: `http://127.0.0.1:8000/api/health`

Первый зарегистрированный пользователь получает роль `admin`, последующие — `user`.

## 2. Эндпоинты бэкенда

| Метод и путь | Статус | Назначение |
|---|---|---|
| `GET /api/health` | Готово | Проверка API и соединения с PostgreSQL |
| `POST /api/auth/signup` | Готово | Регистрация (`name`, `email`, `password`), хеш Argon2 в БД, выдача JWT (`HttpOnly` cookie + JSON) |
| `POST /api/auth/signin` | Готово | Вход (`email`, `password`), проверка хеша, выдача JWT |
| `GET /api/auth/me` | Готово | Текущий пользователь (по `Authorization: Bearer` или cookie `access_token`) |
| `POST /api/auth/signout` | Готово | Выход (очистка cookie `access_token`) |
| `GET /api/chats` | Готово | Список чатов текущего пользователя |
| `POST /api/chats` | Готово | Создать чат: бэкенд выдаёт `chat_id` и пишет `user_id` в Postgres |
| `GET /api/chats/{chat_id}` | Готово | Чат и сообщения из Postgres saver, только если чат принадлежит пользователю |
| `PATCH /api/chats/{chat_id}` | Готово | Обновить title/pin своего чата |
| `DELETE /api/chats/{chat_id}` | Готово | Скрыть свой чат: soft delete, админ ещё видит историю |
| `GET /api/config` | Готово | Публичные лимиты и флаги из `.env` |
| `POST /api/chat` | Готово | SSE-стрим в существующий чат пользователя. Память диалога — Postgres saver |
| `GET /api/chats/{chat_id}/stream` | Готово | Повторное подключение к уже идущему ответу |
| `POST /api/chats/{chat_id}/stop` | Готово | Остановить генерацию в чате |
| `POST /api/chats/{chat_id}/documents` | Готово | Загрузить документ (`PDF`, `DOCX`, `DOC`, `PPTX`, `XLSX`, `XLS`, `TXT`, `MD`) или изображение (`PNG`, `JPG`, `WEBP`, `GIF`) |
| `GET /api/chats/{chat_id}/documents` | Готово | Список документов и изображений чата |
| `GET /api/documents/{document_id}` | Готово | Детали документа (включая извлечённый Markdown и предупреждения) |
| `GET /api/documents/{document_id}/download` | Готово | Скачать исходный файл (для изображений — очищенный от метаданных) |
| `GET /api/documents/{document_id}/preview` | Готово | Предпросмотр изображения (`?size=thumb|full`) |
| `GET /api/documents/{document_id}/images/{image_id}` | Готово | Получить изображение, извлечённое из документа |
| `DELETE /api/documents/{document_id}` | Готово | Удалить документ и связанные файлы с диска |
| `GET /api/admin/users` | Готово | Список пользователей, только `admin` |
| `GET /api/admin/users/{user_id}/chats` | Готово | Чаты пользователя, включая архив |
| `GET /api/admin/chats/{chat_id}` | Готово | Сообщения чата для админа, включая архив |
| `POST /api/admin/chats/{chat_id}/restore` | Готово | Вернуть архивный чат пользователю |
| `GET /api/admin/usage` | Готово | Расход токенов, включая архивные чаты |
| `GET/PATCH /api/admin/settings` | Готово | Подключение модели и общие настройки |
| `POST /api/admin/models` | Готово | Список моделей OpenAI-совместимого API |
| `POST /api/admin/models/test` | Готово | Проверка выбранной модели |

Удалённый пользователем чат хранится `DELETED_CHAT_RETENTION_DAYS` дней, затем очищается. Расход токенов архива при этом сохраняется.

Подробное описание фронтенда — в [`frontend/README.md`](frontend/README.md).
