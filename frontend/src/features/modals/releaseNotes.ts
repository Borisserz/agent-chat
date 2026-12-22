/** Product version, release notes, and read-state helpers. */

import {
  getBrowserStorage,
  readStorage,
  STORAGE_KEYS,
  writeStorage,
} from "../../core/storage";

export const RELEASE_VERSION = "0.1";

type ReleaseGroup = {
  title: string;
  items: string[];
};

type ReleaseNote = {
  version: string;
  date: string;
  groups: ReleaseGroup[];
};

export const releaseNotes: ReleaseNote[] = [
  {
    version: "0.1",
    date: "17 декабря 2026",
    groups: [
      {
        title: "База и авторизация",
        items: [
          "Экран входа и регистрации на базе FastAPI + PostgreSQL.",
          "Сессия через HttpOnly cookie и Bearer JWT.",
        ],
      },
      {
        title: "Минимальный чат",
        items: [
          "Чистый интерфейс диалога с поддержкой Markdown и таблиц.",
          "Боковая панель с чатами, закреплением и папками.",
          "Готовность к подключению LangChain / LangGraph через POST /api/chat.",
        ],
      },
    ],
  },
];

export function releaseIsUnseen(version: string = RELEASE_VERSION): boolean {
  return readStorage(STORAGE_KEYS.releaseSeen, getBrowserStorage("local")) !== version;
}

export function markReleaseSeen(version: string = RELEASE_VERSION): void {
  writeStorage(STORAGE_KEYS.releaseSeen, version, getBrowserStorage("local"));
}
