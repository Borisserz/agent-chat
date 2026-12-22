/** Product version and release notes shown from the sidebar. */

export const RELEASE_VERSION = "0.1";

export type ReleaseGroup = {
  title: string;
  items: string[];
};

export type ReleaseNote = {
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
