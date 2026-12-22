# Agent Chat — Minimal Chat + Auth Base

Веб-интерфейс (React 19 + TypeScript + Vite) и бэкенд-каркас на **FastAPI + PostgreSQL + SQLAlchemy 2.0 (async) + Alembic** с гибридной JWT-авторизацией (`HttpOnly` cookie + `Bearer`) и хешированием паролей через **Argon2** (`pwdlib`).

Минимальное рабочее ядро с чат-агентом на **LangChain / LangGraph** (`POST /api/chat`).

## 1. Единый `.env` и запуск в Docker

Во всём проекте используется **один корневой `.env`** (шаблон [`.env.example`](.env.example)): из него читают Docker Compose, FastAPI и Vite.

Перед стартом заполни `MODEL_NAME`, `MODEL_PATH` и `MODEL_API_KEY` в `.env`.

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
| `DELETE /api/chats/{chat_id}` | Готово | Удалить свой чат |
| `POST /api/chat` | Готово | SSE-стрим в существующий чат пользователя. Память диалога — Postgres saver |

Подробное описание фронтенда — в [`frontend/README.md`](frontend/README.md).
