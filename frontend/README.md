# Agent Chat Frontend (`frontend/`)

React 19 + TypeScript + Vite интерфейс для авторизации, AI-чата со стримингом и админ-панели.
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

- `src/main.tsx` — точка входа (`ErrorBoundary`, `ConfirmProvider`, `AuthGate`, `App` + 9 CSS-модулей в точном порядке каскада).
- `src/config/features.ts` — чтение `VITE_ENABLE_AUTH` и `VITE_API_BASE_URL`.
- `src/api/` — HTTP-клиент (`client.ts` с `credentials: "include"`, `AUTH_EXPIRED_EVENT` и `ApiError`) и каталог эндпоинтов (`endpoints.ts`: `authApi`, `systemApi`, `chatApi`, `folderApi`, `adminApi`).
- `src/app/` — оболочка и хуки (`App.tsx`, `useAppConfig.ts`, `useChatSession.ts`, `useChatHistory.ts`, `useChatChrome.ts`, `useHealthStatus.ts`, `useLiberToast.ts`, `LiberToastBar.tsx`).
- `src/domain/` — чистые типы и логика (`chatTypes.ts`, `chatHistory.ts`, `contextEstimate.ts` с дефолтным окном `40 000` токенов, `chatScroll.ts`, `historyRowMenu.ts`, `openChat.ts`, `helpGuide.ts`, `releaseNotes.ts`, `releaseSeen.ts`).
- `src/features/auth/` — экран входа/регистрации (`AuthGate`, `AuthPage`, `AuthPage.module.css`, `authTypes`).
- `src/features/chat/` — интерфейс чата:
  - `ChatMessages.tsx`, `ChatComposer.tsx` (органическая аура генерации), `ContextRing.tsx` (индикатор 40k), `EmptyState.tsx`, `lightMd.tsx` (re-export).
  - `sidebar/` — модульный левый сайдбар (`Sidebar.tsx`, `SidebarRow.tsx`, `SidebarFolder.tsx`, `SidebarFooter.tsx`, `sidebarFormat.tsx`).
- `src/features/markdown/` — модульный движок Markdown и кода (`MarkdownRenderer.tsx`, `CodeBlock.tsx`, `CopyButton.tsx`, `highlight.ts` с `highlight.js/lib/core`, `parser.ts`, `index.ts`).
- `src/features/admin/` — построчная drill-down админка:
  - `AdminPanel.tsx` (оболочка + навигация), `adminFormat.ts`.
  - `ArchiveSection.tsx` → `ArchiveUsersTable.tsx`, `ArchiveChatsTable.tsx`, `ArchiveTranscript.tsx`.
  - `UsageSection.tsx`, `ConnectionSection.tsx`, `GeneralSection.tsx`, `ThemeSection.tsx`.
- `src/shared/` — модалки и утилиты (`SettingsModal`, `HelpModal`, `ReleaseSheet`, `ConfirmModal`, `ErrorBoundary`, `storage`, `theme`, `useFocusTrap`, `icons`).
- `src/lib/sanitizeHtml.ts` — HTML-санитизация на базе DOMPurify для Markdown и подсветки синтаксиса.
- `src/styles/` — `tokens.css`, `shell.css`, `sidebar.css`, `chat.css`, `code.css`, `composer.css`, `modals.css`, `admin.css`, `admin-sections.css`.

## Ограничения со стороны бэкенда

Список требований, для которых пока не хватает полей/эндпоинтов в `backend/`, вынесен в [`BACKEND_GAPS.md`](BACKEND_GAPS.md).
