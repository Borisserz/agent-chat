/** Time-of-day home greeting from the local clock and the account name. */

export type HomeGreeting = {
  title: string;
  subtitle: string;
};

type DayPart = "morning" | "day" | "evening" | "night";

const HELLO: Record<DayPart, string> = {
  morning: "Доброе утро",
  day: "Добрый день",
  evening: "Добрый вечер",
  night: "Доброй ночи",
};

const SUBTITLES: Record<DayPart, readonly string[]> = {
  morning: ["С чего начнём сегодня?", "Какой план на день?", "Что разберём с утра?"],
  day: ["Чем займёмся?", "Что нужно сделать?", "Куда двинемся дальше?"],
  evening: ["Подведём итоги дня?", "Что ещё успеем сегодня?", "Разберём оставшееся?"],
  night: ["Что разберём перед сном?", "Ещё один вопрос на сегодня?", "Можно спокойно добить хвосты."],
};

export function dayPart(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "day";
  if (hour >= 17 && hour < 23) return "evening";
  return "night";
}

export function hasCyrillic(value: string): boolean {
  return /[А-Яа-яЁё]/.test(value);
}

export function greetingFirstName(name?: string | null): string {
  const first = name?.trim().split(/\s+/)[0] ?? "";
  if (!first || /[A-Za-z]/.test(first)) return "";
  return first;
}

export function homeGreeting(name?: string | null, now = new Date()): HomeGreeting {
  const part = dayPart(now.getHours());
  const firstName = greetingFirstName(name);
  const hello = HELLO[part];
  const options = SUBTITLES[part];
  return {
    title: firstName ? `${hello}, ${firstName}` : hello,
    subtitle: options[now.getDate() % options.length],
  };
}
