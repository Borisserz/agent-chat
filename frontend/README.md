# Agent Chat Frontend (`frontend/`)

React 19 + TypeScript + Vite интерфейс для авторизации, AI-чата со стримингом и админ-панели.
Архитектура `src/` зеркалит `backend/app/` со строгими однонаправленными зависимостями между слоями и изолированными фичами.
Палитра: **Nocturnal Sapphire & Obsidian Graphite** (тёмная) и **Crisp Alabaster** (светлая) + системный режим.

## Команды

| Команда | Назначение |
|---|---|
| `npm run dev` | Запуск Vite dev-сервера (читает настройки из корневого `../.env`) |
| `npm run typecheck` | Проверка типов TypeScript (`tsc -b`) |
| `npm test` | Запуск unit-тестов (`node:test` без лишних зависимостей) |
| `npm run build` | Проверка типов `tsc -b` + production-сборка `vite build` |
| `npm run preview` | Предпросмотр собранного `dist/` |

## Переменные окружения (`src/core/config.ts`)

Все переменные задаются в **едином корневом `.env`** (шаблон `../.env.example`):

| Переменная | По умолчанию (`.env.example`) | Описание |
|---|---|---|
| `VITE_ENABLE_AUTH` | `1` | `1` — включает экран входа `AuthGate`; `0` — отключает |
| `VITE_API_BASE_URL` | `""` | Внешний origin API (пусто = relative `/api/...` через Vite proxy) |
| `API_URL` | `http://127.0.0.1:8000` | Target для Vite dev proxy (`/api` → бэкенд) |

## Архитектура `src/`

Правило зависимостей: `types/` ← `core/` ← `api/` и `shared/` (включая `shared/markdown/`) ← `features/` (без cross-feature импортов) ← `app/` ← `main.tsx`.

Каждая фича (`auth`, `chat`, `admin`, `modals`) экспортирует публичный API через `index.ts`; `app/` и `main.tsx` импортируют фичи только через эти barrel-файлы.

- `src/main.tsx` — точка входа (`applyTheme`, `watchSystemTheme`, `ErrorBoundary`, `ConfirmProvider`, `AuthGate`, `App` + 9 CSS-файлов в порядке каскада).
- `src/types/` — чистые TypeScript DTO и контракты (зеркало `backend/app/schemas/`, без runtime-импортов): `auth.ts`, `chat.ts`, `admin.ts`, `system.ts`, `index.ts`.
- `src/core/` — базовая инфраструктура (зеркало `backend/app/core/`): `config.ts`, `errors.ts` (`ApiError`, `getErrorMessage`, `isAbortError`), `format.ts`, `sanitize.ts` (`escapeHtml`, `sanitizeHtml` через DOMPurify), `storage.ts`, `theme.ts`.
- `src/api/` — HTTP и SSE транспорт по доменам (зеркало `backend/app/api/routers/`): `client.ts` (`jsonInit`, `apiJson`, `apiVoid`, `apiStream`), `sse.ts` (дискриминированный союз `ChatStreamEvent`), `auth.ts`, `system.ts`, `chats.ts`, `folders.ts`, `admin.ts`, `index.ts`.
- `src/shared/` — переиспользуемые примитивы без доменной логики:
  - `hooks/`: `useAsyncResource.ts`, `useFocusTrap.ts`, `useInlineRename.ts`, `useModalDialog.ts` (стек Escape для вложенных модалок, focus trap, ref-counted scroll lock), `useTheme.ts`.
  - `ui/`: `ConfirmModal.tsx`, `CopyButton.tsx`, `ErrorBoundary.tsx`, `ModalDialog.tsx`, `ToastBar.tsx`, `icons.tsx`.
  - `markdown/`: `MarkdownRenderer.tsx`, `CodeBlock.tsx`, `highlight.ts`, `parser.ts` (заголовки `h2`–`h6`, таблицы, списки, цитаты, стриминговая стабилизация), `index.ts`.
- `src/features/` — изолированные вертикальные продуктовые модули (каждый с `index.ts`):
  - `auth/` — `AuthGate.tsx`, `AuthPage.tsx`, `AuthPage.module.css`, `index.ts`.
  - `chat/` (`index.ts`):
    - `lib/`: `chatMappers.ts`, `chatScroll.ts`, `contextEstimate.ts`, `openChatStorage.ts`, `streamPacer.ts`.
    - `hooks/`: `useAutoResize.ts`, `useChatFolders.ts`, `useChatHistory.ts`, `useChatScroll.ts`, `useChatSearch.ts`, `useChatSession.ts`, `useChatWorkspace.ts`.
    - `components/`: `ChatComposer.tsx`, `ChatMessages.tsx`, `ContextRing.tsx`, `EmptyState.tsx`, `GenerationBanner.tsx`.
    - `sidebar/`: `Sidebar.tsx`, `SidebarFolder.tsx`, `SidebarFooter.tsx`, `SidebarRow.tsx`, `SidebarRowList.tsx`, `SidebarSearch.tsx`, `highlightMatch.tsx`, `menuPosition.ts`.
  - `admin/` — `AdminPanel.tsx`, `useAdminArchive.ts`, `ArchiveSection.tsx`, `ArchiveUsersTable.tsx`, `ArchiveChatsTable.tsx`, `ArchiveTranscript.tsx`, `UsageSection.tsx`, `ConnectionSection.tsx`, `GeneralSection.tsx`, `ThemeSection.tsx`, `adminFormat.ts`, `index.ts`.
  - `modals/` — `HelpModal.tsx`, `helpGuide.ts`, `ReleaseSheet.tsx`, `releaseNotes.ts`, `SettingsModal.tsx`, `index.ts`.
- `src/app/` — тонкая оболочка композиции: `App.tsx`, `useAppConfig.ts`, `useHealthStatus.ts`, `useToast.ts`.
- `src/styles/` — `tokens.css`, `shell.css` (включая toast), `sidebar.css`, `chat.css`, `code.css`, `composer.css`, `modals.css` (включая health list), `admin.css`, `admin-sections.css`.
- `tests/` — unit-тесты на `node:test` (`ts-loader.mjs`, `errors.test.ts`, `sse.test.ts`, `markdown.test.ts`, `chat-lib.test.ts`).

## Ограничения со стороны бэкенда

Список требований, для которых пока не хватает полей/эндпоинтов в `backend/`, вынесен в [`BACKEND_GAPS.md`](BACKEND_GAPS.md).
