/** Shared theme switcher cards with Obsidian Linear Pro live previews. */

import type { ThemePreference } from "../../core/theme";
import { useTheme } from "../hooks/useTheme";

const OPTIONS: Array<{ id: ThemePreference; label: string; hint: string }> = [
  { id: "light", label: "Светлая", hint: "Чистый фон и стальной графит" },
  { id: "dark", label: "Тёмная", hint: "Обсидиановый графит и кобальт" },
  { id: "system", label: "Системная", hint: "Подстраивается под тему устройства" },
];

export function ThemePicker() {
  const { theme, setTheme } = useTheme();

  return (
    <div className="admin-theme-grid" role="radiogroup" aria-label="Тема оформления">
      {OPTIONS.map((option) => {
        const active = theme === option.id;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={active}
            className={`admin-theme-card${active ? " is-active" : ""}`}
            onClick={() => setTheme(option.id)}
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
