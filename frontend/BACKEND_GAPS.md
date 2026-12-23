# Бэкенд-долг закрыт (`BACKEND_GAPS.md`)

Все пункты аудита P0–P2 закрыты в коде. Этот файл фиксирует итог, а не открытые задачи.

## Сводка

| ID | Статус | Что сделано |
|---|---|---|
| P0-1 | закрыто | `AdminUserPublic` отдаёт `active_chat_count`; `chat_count` остаётся суммой всех чатов |
| P0-2 | закрыто | `signout` читает Bearer или cookie и отзывает только текущий `jti`; `POST /api/auth/signout-all` поднимает `token_version` |
| P0-3 | закрыто | `model_api_key` шифруется Fernet; URL проверяется на metadata/link-local; список моделей возвращает `{models, truncated}` |
| P0-4 | закрыто | оверрайды перечитываются по `app_settings.updated_at`; генерации и SSE-события живут в Postgres |
| P0-5 | закрыто | `align_cancelled_turn` берёт `last_ai_text(extras)` |
| P1-1 | закрыто | `last_active_at` в списке пользователей админки |
| P1-2 | закрыто | редактируемый `system_prompt` сохраняется и подставляется в граф |
| P1-3 | закрыто | `model_context_window`, токены в `ChatDetail` и SSE `done`, оценка кириллицы |
| P1-4 | закрыто | usage считается SQL-агрегацией, старые чаты бэкофиллятся, есть фильтры `from`/`to` |
| P1-5 | закрыто | опциональные `limit`/`cursor` на списочных эндпоинтах, курсор в `X-Next-Cursor` |
| P1-6 | закрыто | `model_name` в `GET /api/config` |
| P2-1 | закрыто | `HealthResponse` в OpenAPI |
| P2-2 | закрыто | `get_generation_hub` / `get_graph` в `deps.py` |
| P2-3 | закрыто | поиск отдаёт `message_id`, `message_seq`, `role` или `null` для совпадения только в заголовке |
| P2-4 | закрыто | `frontend/docker-entrypoint.sh` синхронизирует `node_modules` по хэшу lockfile |

Локальные модели по-прежнему можно указывать как `http://127.0.0.1:...` или `http://host.docker.internal:...`.
