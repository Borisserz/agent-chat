# Agent Chat Frontend (`frontend/`)

React 19 + TypeScript + Vite интерфейс для авторизации, AI-чата со стримингом и админ-панели.
Архитектура `src/` зеркалит `backend/app/` со строгим 7-слойным DAG, изолированными фичами и автоматическими архитектурными тестами.
Палитра: **Nocturnal Sapphire & Obsidian Graphite** (тёмная) и **Crisp Alabaster** (светлая) + системный режим.

## Команды

| Команда | Назначение |
|---|---|
| `npm run dev` | Запуск Vite dev-сервера (читает настройки из корневого `../.env`) |
| `npm run typecheck` | Проверка типов TypeScript для `src/` и `tests/` (`tsc -b && tsc -p tsconfig.test.json`) |
| `npm test` | Запуск unit- и архитектурных тестов (`node:test` без лишних зависимостей) |
| `npm run build` | Проверка типов `tsc -b` + production-сборка `vite build` |
| `npm run check` | Полная проверка: `typecheck && test && build` |
| `npm run preview` | Предпросмотр собранного `dist/` |

## Переменные окружения (`src/core/config.ts`)

Все переменные задаются в **едином корневом `.env`** (шаблон `../.env.example`):

| Переменная | По умолчанию (`.env.example`) | Описание |
|---|---|---|
| `VITE_ENABLE_AUTH` | `1` | `1` — включает экран входа `AuthGate`; `0` — отключает |
| `VITE_API_BASE_URL` | `""` | Внешний origin API (пусто = relative `/api/...` через Vite proxy) |
| `API_URL` | `http://127.0.0.1:8000` | Target для Vite dev proxy (`/api` → бэкенд) |

## Архитектура `src/`

Строгий 7-слойный DAG (проверяется в `tests/architecture.test.ts`):

`types` ← `core` ← `api` ← `shared` ← `features/*` ← `app` ← `main`

- **0 циклических зависимостей**, **0 cross-feature импортов** и **0 импортов вверх по слоям**.
- `app/` импортирует фичи только через публичный `index.ts` (или lazy-точку `features/admin/AdminTabContent.tsx`).

### Слои и ключевые модули

- `src/main.tsx` — точка входа (`applyTheme`, `watchSystemTheme`, `ErrorBoundary`, `AppConfigProvider`, `ToastProvider`, `ConfirmProvider`, `AuthGate`, `App` + каскад базовых CSS-файлов).
- `src/types/` — чистые TypeScript DTO и контракты (зеркало `backend/app/schemas/`, без runtime-импортов и без orphan-barrel `index.ts`): `auth.ts`, `chat.ts`, `admin.ts`, `system.ts`.
- `src/core/` — базовая инфраструктура (зеркало `backend/app/core/`): `config.ts`, `errors.ts` (`ApiError`, `getErrorMessage`, `isAbortError`), `format.ts` (включая канонический `getInitials`), `sanitize.ts` (`escapeHtml`, `sanitizeHtml` через DOMPurify без `style` в `ALLOWED_ATTR`), `storage.ts`, `theme.ts`.
- `src/api/` — HTTP и SSE транспорт по доменам (зеркало `backend/app/api/routers/`): `client.ts` (`apiChecked`, `apiJson`, `apiStream`, `apiStreamOrNoContent`, защита от cross-origin absolute URL), `sse.ts` (строгий `isStreamEvent`, cross-chunk CRLF/CR, раннее завершение на `done`/`error`), `auth.ts`, `system.ts`, `chats.ts`, `folders.ts`, `admin.ts`, `index.ts`.
- `src/shared/` — переиспользуемые примитивы без доменной логики:
  - `providers/`: `AppConfigProvider.tsx` (единый запрос `/api/config`), `ToastProvider.tsx` (единый `ToastBar` + `useToast`), `index.ts`.
  - `hooks/`: `useAsyncResource.ts` (`AbortSignal`, сохранение данных при ошибке refresh), `useFocusTrap.ts`, `useInlineRename.ts`, `useModalDialog.ts`, `usePresence.ts`, `index.ts`.
  - `ui/`: `Badge.tsx`, `Button.tsx`, `ConfirmModal.tsx`, `CopyButton.tsx`, `DialogShell.tsx`, `ErrorBoundary.tsx`, `Input.tsx`, `ModalDialog.tsx`, `Skeleton.tsx`, `ToastBar.tsx`, `icons.tsx`, `index.ts`.
  - `markdown/`: `MarkdownRenderer.tsx`, `CodeBlock.tsx`, `parser.ts` (на базе `marked` + стриминговая стабилизация), `highlight.ts` + ленивый async-чанк `highlightEngine.ts` (`highlight.js`), `index.ts`.
- `src/features/` — изолированные вертикальные продуктовые модули:
  - `auth/` — `AuthGate.tsx`, `AuthPage.tsx`, `AuthPage.module.css`, `index.ts`.
  - `chat/` (`index.ts` экспортирует только `ChatWorkspace` и `ChatWorkspaceProps`):
    - `ChatWorkspace.tsx` — оболочка чата (topbar, sidebar, messages, composer, горячие клавиши, scroll/resize).
    - `lib/`: `chatStreamStore.ts`, `streamPacer.ts`, `chatMappers.ts`, `chatScroll.ts`, `contextEstimate.ts`, `openChatStorage.ts`.
    - `hooks/`: `useChatWorkspace.ts`, `useChatSession.ts`, `useChatHistory.ts`, `useChatFolders.ts`, `useChatSearch.ts`, `useChatScroll.ts`, `useAutoResize.ts`.
    - `components/`: `ChatComposer.tsx`, `ChatMessages.tsx`, `ContextRing.tsx`, `GenerationBanner.tsx`, `useFlipVertical.ts`.
    - `sidebar/`: `Sidebar.tsx`, `SidebarActionsContext.tsx`, `SidebarFolder.tsx`, `SidebarFooter.tsx`, `SidebarRow.tsx`, `SidebarRowList.tsx`, `SidebarSearch.tsx`, `highlightMatch.tsx`, `menuPosition.ts`, `useMenuDismiss.ts`.
  - `settings/` — `SettingsDialog.tsx` (личные вкладки + слот `renderAdminTab`), `ProfileTab.tsx`, `ThemeTab.tsx`, `ThemePicker.tsx`, `useTheme.ts`, `ServicesTab.tsx`, `useHealthStatus.ts` (ленивый опрос `/api/health`), `index.ts`.
  - `admin/` (lazy-чанк `AdminTabContent.tsx` + ленивый CSS `styles/admin.css`): `AdminTabContent.tsx`, `AdminPrimitives.tsx`, `useAdminArchive.ts`, `useAdminSettings.ts`, `ArchiveSection.tsx`, `ArchiveUsersTable.tsx`, `ArchiveChatsTable.tsx`, `ArchiveTranscript.tsx`, `UsageSection.tsx`, `ConnectionSection.tsx`, `GeneralSection.tsx`, `adminFormat.ts`, `index.ts`.
  - `modals/` — `HelpModal.tsx`, `Kbd.tsx`, `helpGuide.ts`, `ReleaseSheet.tsx`, `releaseNotes.ts`, `index.ts`.
- `src/app/` — тонкий корень композиции: `App.tsx` (монтирует `ChatWorkspace`, `SettingsDialog`, модалки и lazy `AdminTabContent`).
- `src/styles/` — `tokens.css`, `shell.css`, `ui.css`, `sidebar.css`, `chat.css`, `code.css`, `composer.css`, `modals.css`, `settings.css`, и ленивый `admin.css`.
- `tests/` — `node:test` (`ts-loader.mjs`, `architecture.test.ts`, `client-and-core.test.ts`, `errors.test.ts`, `sse.test.ts`, `markdown.test.ts`, `chat-lib.test.ts`, `chat-stream-store.test.ts`).

## Ограничения со стороны бэкенда

Список требований, для которых пока не хватает полей/эндпоинтов в `backend/`, вынесен в [`BACKEND_GAPS.md`](BACKEND_GAPS.md).
