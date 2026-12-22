/** Product version, release notes, and read-state helpers. */

import {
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
        title: "Доступ и настройки",
        items: [
          "Вход и регистрация с защищённой cookie-сессией.",
          "Единое окно настроек: профиль, тема оформления, статус сервисов и панель администратора.",
        ],
      },
      {
        title: "Чаты",
        items: [
          "Потоковые ответы ассистента с поддержкой Markdown, таблиц и блоков кода.",
          "История переписок с закреплением, папками и поиском по сообщениям.",
        ],
      },
    ],
  },
];

export function releaseIsUnseen(version: string = RELEASE_VERSION): boolean {
  return readStorage(STORAGE_KEYS.releaseSeen) !== version;
}

export function markReleaseSeen(version: string = RELEASE_VERSION): void {
  writeStorage(STORAGE_KEYS.releaseSeen, version);
}
