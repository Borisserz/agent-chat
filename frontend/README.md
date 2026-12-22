# Agent Chat Frontend (`frontend/`)

Минимальный React 19 + TypeScript + Vite интерфейс для авторизации и базового AI-чата.

## Команды

| Команда | Назначение |
|---|---|
| `npm run dev` | Запуск Vite dev-сервера (читает настройки из корневого `../.env`) |
| `docker compose up -d --build` | Запуск Postgres, бэкенда и фронта в Docker |
| `npm run build` | Проверка типов `tsc -b` + production-сборка `vite build` |
| `npm run preview` | Предпросмотр собранного `dist/` |

## Переменные окружения (`src/config/features.ts`)

Все переменные задаются в **едином корневом `.env`** (скопируй `../.env.example` в `../.env`):

| Переменная | По умолчанию (`.env.example`) | Описание |
|---|---|---|
| `VITE_ENABLE_AUTH` | `1` | `1` — включает экран входа `AuthGate`; `0` — отключает |
| `VITE_API_BASE_URL` | `""` | Внешний origin API (пусто = relative `/api/...` через Vite proxy) |
| `API_URL` | `http://127.0.0.1:8000` | Target для Vite dev proxy (`/api` → бэкенд) |

## Архитектура `src/`

- `src/main.tsx` — точка входа (`ErrorBoundary`, `ConfirmProvider`, `AuthGate`, `App` + 5 базовых CSS-файлов).
- `src/config/features.ts` — чтение `VITE_ENABLE_AUTH` и `VITE_API_BASE_URL`.
- `src/api/` — HTTP-клиент (`client.ts` с `credentials: "include"` и `ApiError`) и каталог эндпоинтов (`endpoints.ts`: `authApi`, `systemApi.health`, `chatApi.send`).
- `src/app/` — оболочка и хуки (`App.tsx`, `useChatSession.ts`, `useChatHistory.ts`, `useChatChrome.ts`, `useHealthStatus.ts`, `useLiberToast.ts`, `LiberToastBar.tsx`).
- `src/features/auth/` — экран входа/регистрации (`AuthGate`, `AuthPage`, `AuthPage.module.css`, `authTypes`).
- `src/features/chat/` — интерфейс чата и левого сайдбара (`Sidebar`, `ChatMessages`, `ChatComposer`, `EmptyState`, `lightMd`).
- `src/domain/` — чистые типы и логика (`chatTypes.ts`, `chatHistory.ts`, `chatScroll.ts`, `historyRowMenu.ts`, `openChat.ts`, `helpGuide.ts`, `releaseNotes.ts`, `releaseSeen.ts`).
- `src/shared/` — модалки и утилиты (`SettingsModal`, `HelpModal`, `ReleaseSheet`, `ConfirmModal`, `ErrorBoundary`, `storage`, `useFocusTrap`, `icons`).
- `src/lib/sanitizeHtml.ts` — HTML-санитизация на базе DOMPurify для Markdown-ответов.
- `src/styles/` — `tokens.css`, `shell.css`, `chat.css`, `composer.css`, `modals.css`.
