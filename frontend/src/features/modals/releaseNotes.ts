/** Product version, release notes, and read-state helpers. */

import {
  readStorage,
  STORAGE_KEYS,
  writeStorage,
} from "../../core/storage";

export const RELEASE_VERSION = "0.2";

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
    version: "0.2",
    date: "29 декабря 2026",
    groups: [
      {
        title: "Чат и удобство",
        items: [
          "Очередь на 1 сообщение во время генерации, цитирование выделенного фрагмента, поиск по открытому чату (Cmd/Ctrl+F) и навигация по длинным веткам.",
          "Повтор ошибочного запроса сохраняет прикреплённые файлы; черновики и цитаты сохраняются отдельно для каждого чата.",
          "Динамические приветствия по времени суток на пустом экране и настраиваемый зимний режим в «Оформлении».",
        ],
      },
      {
        title: "Документы и изображения",
        items: [
          "Поддержка PDF, DOCX, DOC, XLSX, XLS, PPTX, TXT, MD и изображений с предпросмотром, графиками и хранением в MinIO/S3.",
        ],
      },
      {
        title: "Профиль и администрирование",
        items: [
          "Редактирование имени, личный системный промпт в профиле и выход на всех устройствах («Выйти везде»).",
          "Компактная карточка подключения модели, аккордеон параметров и автоматическая проверка лимита контекста у провайдера.",
        ],
      },
    ],
  },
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
