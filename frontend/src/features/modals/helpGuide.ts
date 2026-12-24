/** User-facing Agent Chat help copy and keyboard shortcuts. */

type HelpSection = {
  id: string;
  title: string;
  paragraphs?: string[];
  bullets?: string[];
};

export type HelpShortcut = {
  keys: string[];
  label: string;
};

export const HELP_GUIDE_TITLE = "Как пользоваться Agent Chat";
export const HELP_GUIDE_EYEBROW = "Справка";

const IS_MAC =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent ||
      "",
  );

const PRIMARY_MOD_KEY = IS_MAC ? "Cmd" : "Ctrl";

export const HELP_SHORTCUTS: HelpShortcut[] = [
  { keys: ["Enter"], label: "Отправить сообщение" },
  { keys: ["Shift", "Enter"], label: "Перенести строку" },
  { keys: ["Esc"], label: "Остановить генерацию или закрыть окно" },
  { keys: ["↑"], label: "Вернуть последний запрос в пустое поле" },
  { keys: [PRIMARY_MOD_KEY, "\\"], label: "Свернуть или открыть боковое меню" },
];

export const HELP_GUIDE_SECTIONS: HelpSection[] = [
  {
    id: "what",
    title: "Что это",
    paragraphs: [
      "Agent Chat — рабочее пространство для диалога с AI-ассистентом.",
      "Поддерживается потоковый вывод ответов, сохранение истории, папки, авторизация и панель администратора.",
    ],
  },
  {
    id: "chat",
    title: "Чат и ответы",
    bullets: [
      "Следующий вопрос можно набирать прямо во время генерации текущего ответа.",
      "На запросах доступны кнопки копирования и вставки в черновик (без автоотправки); при ошибке — кнопка «Повторить».",
      "Ответы поддерживают Markdown: заголовки, вложенные списки, чекбоксы, таблицы с выравниванием и блоки кода с переносом строк и сворачиванием длинных листингов.",
      `Документы и изображения (PDF, DOCX, DOC, XLSX, XLS, TXT, MD, PNG, JPG, WEBP, GIF) можно прикреплять кнопкой скрепки, перетаскиванием или через ${PRIMARY_MOD_KEY}+V; список активных файлов открывается в панели «Файлы».`,
      "Индикатор контекста справа от поля ввода показывает примерное заполнение окна с учётом кириллицы и черновика.",
    ],
  },
  {
    id: "history",
    title: "Чаты и папки",
    bullets: [
      "История автоматически группируется по датам: «Сегодня», «Вчера», «Последние 7 дней» и «Ранее».",
      "Поиск в верхней части меню находит совпадения по сообщениям всех чатов.",
      "Кнопка «⋯» на строке или правый клик открывает меню: закрепить, переименовать, перенести в папку или удалить.",
    ],
  },
  {
    id: "account",
    title: "Настройки и сервисы",
    bullets: [
      "Меню профиля внизу боковой панели открывает единое окно настроек: профиль, оформление (Светлая / Тёмная / Системная), статус API, PostgreSQL и модели LLM, «Что нового» и выход.",
      "Для администраторов в том же окне доступны разделы пользователей и архива чатов, расхода токенов, подключения модели и общих настроек.",
    ],
  },
];
