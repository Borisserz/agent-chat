# Agent Chat — Frontend

Минимальный веб-интерфейс (React 19 + TypeScript + Vite) с экраном входа и чистым чатом для подключения бэкенда на **FastAPI + LangChain / LangGraph**.

- Бэкенд-сервис авторизации (`backend/`) разрабатывается в ветке `boris`.

## Быстрый старт

Из корня репозитория можно скопировать шаблон переменных окружения:

```bash
cp .env.example .env
```

Затем запустить фронтенд:

```bash
cd frontend
npm install
npm run dev
```

По умолчанию (`VITE_ENABLE_AUTH=1`) интерфейс открывает экран входа/регистрации и проксирует `/api/*` на `API_URL` (`http://127.0.0.1:8000`). Для предпросмотра самого чата без бэкенда авторизации можно временно задать `VITE_ENABLE_AUTH=0`.

## Контракт чата (`POST /api/chat`)

- **Запрос:** `{ "message": string, "history": [{ "role": "user" | "assistant", "content": string }], "chat_id": string }`
- **Ответ:** `{ "reply": string }` (также принимаются `content` или `message`).

Подробная структура `frontend/src/` — в [`frontend/README.md`](frontend/README.md).
