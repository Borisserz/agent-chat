# Agent Chat — Minimal Chat + Auth Base

Веб-интерфейс (React 19 + TypeScript + Vite) и бэкенд-каркас на **FastAPI + PostgreSQL + SQLAlchemy 2.0 (async) + Alembic** с гибридной JWT-авторизацией (`HttpOnly` cookie + `Bearer`) и хешированием паролей через **Argon2** (`pwdlib`).

Минимальное рабочее ядро для разработки бэкенда на **LangChain / LangGraph**.

## 1. Единый `.env` и запуск (PostgreSQL в Docker + FastAPI + Frontend)

Во всём проекте используется **один корневой `.env`** (шаблон [`.env.example`](.env.example)): из него читают Docker Compose, FastAPI и Vite.

### Шаг A. Создать `.env` и поднять PostgreSQL

Из корня репозитория:

```bash
cp .env.example .env
uv run python -c "import secrets; print(secrets.token_hex(32))"
docker compose up -d
```

### Шаг B. Запустить FastAPI бэкенд (`backend/`)

```bash
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

- Swagger UI: `http://127.0.0.1:8000/docs`
- Healthcheck: `http://127.0.0.1:8000/api/health`

### Шаг C. Запустить фронтенд (`frontend/`)

```bash
cd frontend
npm install
npm run dev
```

Откроется `http://localhost:5173` с экраном входа/регистрации (`VITE_ENABLE_AUTH=1` подтягивается из корневого `.env`). Первый зарегистрированный пользователь получает роль `admin`, последующие — `user`.

## 2. Эндпоинты бэкенда

| Метод и путь | Статус | Назначение |
|---|---|---|
| `GET /api/health` | Готово | Проверка API и соединения с PostgreSQL |
| `POST /api/auth/signup` | Готово | Регистрация (`name`, `email`, `password`), хеш Argon2 в БД, выдача JWT (`HttpOnly` cookie + JSON) |
| `POST /api/auth/signin` | Готово | Вход (`email`, `password`), проверка хеша, выдача JWT |
| `GET /api/auth/me` | Готово | Текущий пользователь (по `Authorization: Bearer` или cookie `access_token`) |
| `POST /api/auth/signout` | Готово | Выход (очистка cookie `access_token`) |
| `POST /api/chat` | Ожидается | Контракт для LangChain / LangGraph: `{ message, history, chat_id }` → `{ reply }` |

Подробное описание фронтенда — в [`frontend/README.md`](frontend/README.md).
