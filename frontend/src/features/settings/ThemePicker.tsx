/** Theme switcher cards with Obsidian Linear Pro live previews. */

import type { KeyboardEvent } from "react";
import type { ThemePreference } from "../../core/theme";
import { useTheme } from "./useTheme";

const OPTIONS: Array<{ id: ThemePreference; label: string; hint: string }> = [
  { id: "light", label: "Светлая", hint: "Чистый фон и стальной графит" },
  { id: "dark", label: "Тёмная", hint: "Обсидиановый графит и кобальт" },
  { id: "system", label: "Системная", hint: "Подстраивается под тему устройства" },
];

export function ThemePicker() {
  const { theme, setTheme } = useTheme();

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== "ArrowRight" &&
      event.key !== "ArrowDown" &&
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const currentIndex = Math.max(
      0,
      OPTIONS.findIndex((option) => option.id === theme),
    );
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % OPTIONS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + OPTIONS.length) % OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = OPTIONS.length - 1;
    }
    const nextOption = OPTIONS[nextIndex];
    if (!nextOption) return;
    setTheme(nextOption.id);
    const radios = event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="radio"]:not(:disabled)',
    );
    radios[nextIndex]?.focus();
  };

  return (
    <div
      className="admin-theme-grid"
      role="radiogroup"
      aria-label="Тема оформления"
      onKeyDown={handleKeyDown}
    >
      {OPTIONS.map((option) => {
        const active = theme === option.id;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            className={`admin-theme-card${active ? " is-active" : ""}`}
            onClick={(event) => {
              const origin =
                event.clientX !== 0 || event.clientY !== 0
                  ? { x: event.clientX, y: event.clientY }
                  : undefined;
              setTheme(option.id, origin);
            }}
          >
            <span className={`admin-theme-preview is-${option.id}`} aria-hidden="true" />
            <strong>{option.label}</strong>
            <small>{option.hint}</small>
          </button>
        );
      })}
    </div>
  );
}
