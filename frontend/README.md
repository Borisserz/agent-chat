# Agent Chat Frontend (`frontend/`)

React 19 + TypeScript + Vite интерфейс для авторизации, AI-чата со стримингом и админ-панели.
Архитектура `api/` и `domain/` зеркалит `backend/app/api/routers/` и `backend/app/schemas/`.
Палитра: **Nocturnal Sapphire & Obsidian Graphite** (тёмная) и **Crisp Alabaster** (светлая) + системный режим.

## Команды

| Команда | Назначение |
|---|---|
| `npm run dev` | Запуск Vite dev-сервера (читает настройки из корневого `../.env`) |
| `npm run build` | Проверка типов `tsc -b` + production-сборка `vite build` |
| `npm run preview` | Предпросмотр собранного `dist/` |

## Переменные окружения (`src/config/features.ts`)

Все переменные задаются в **едином корневом `.env`** (шаблон `../.env.example`):

| Переменная | По умолчанию (`.env.example`) | Описание |
|---|---|---|
| `VITE_ENABLE_AUTH` | `1` | `1` — включает экран входа `AuthGate`; `0` — отключает |
| `VITE_API_BASE_URL` | `""` | Внешний origin API (пусто = relative `/api/...` через Vite proxy) |
| `API_URL` | `http://127.0.0.1:8000` | Target для Vite dev proxy (`/api` → бэкенд) |

## Архитектура `src/`

- `src/main.tsx` — точка входа (`ErrorBoundary`, `ConfirmProvider`, `AuthGate`, `App` + 9 CSS-модулей в порядке каскада).
- `src/config/features.ts` — чтение `VITE_ENABLE_AUTH` и `VITE_API_BASE_URL`.
- `src/api/` — HTTP и SSE по доменам (зеркало `backend/app/api/routers/`):
  - `client.ts`, `sse.ts`, `auth.ts`, `system.ts`, `chats.ts`, `folders.ts`, `admin.ts`, `index.ts`.
- `src/domain/` — чистые типы и логика (зеркало `backend/app/schemas/`):
  - `chat.ts`, `admin.ts`, `system.ts`, `chatHistory.ts`, `contextEstimate.ts` (`40 000` токенов), `streamPacer.ts`, `chatScroll.ts`, `historyRowMenu.ts`, `openChat.ts`, `helpGuide.ts`, `releaseNotes.ts`, `releaseSeen.ts`.
- `src/app/` — оболочка и хуки (`App.tsx`, `useAppConfig.ts`, `useChatSession.ts`, `useChatHistory.ts`, `useChatScroll.ts`, `useAutoResize.ts`, `useHealthStatus.ts`, `useToast.ts`).
- `src/features/auth/` — экран входа/регистрации (`AuthGate`, `AuthPage`, `AuthPage.module.css`, `authTypes`).
- `src/features/chat/` — интерфейс чата (`ChatMessages`, `ChatComposer`, `ContextRing`, `EmptyState`, `Sidebar` + `sidebar/`).
- `src/features/markdown/` — Markdown, подсветка синтаксиса (`highlight.js/lib/core`) и копирование (`MarkdownRenderer`, `CodeBlock`, `CopyButton`, `highlight`, `parser`, `index`).
- `src/features/admin/` — построчная drill-down админка (`AdminPanel`, `ArchiveSection` → `ArchiveUsersTable` / `ArchiveChatsTable` / `ArchiveTranscript`, `UsageSection`, `ConnectionSection`, `GeneralSection`, `ThemeSection`, `adminFormat`).
- `src/shared/` — общие компоненты и утилиты (`ToastBar`, `ConfirmModal`, `SettingsModal`, `HelpModal`, `ReleaseSheet`, `ErrorBoundary`, `storage`, `theme`, `useFocusTrap`, `icons`).
- `src/lib/sanitizeHtml.ts` — HTML-санитизация на базе DOMPurify для Markdown и кода.
- `src/styles/` — `tokens.css`, `shell.css`, `sidebar.css`, `chat.css`, `code.css`, `composer.css`, `modals.css`, `admin.css`, `admin-sections.css`.

## Ограничения со стороны бэкенда

Список требований, для которых пока не хватает полей/эндпоинтов в `backend/`, вынесен в [`BACKEND_GAPS.md`](BACKEND_GAPS.md).
