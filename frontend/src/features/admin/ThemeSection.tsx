/** Admin theme switcher with live-accurate Nocturnal Sapphire & Crisp Alabaster previews. */

import { useState } from "react";
import {
  applyTheme,
  readThemePreference,
  saveThemePreference,
  type ThemePreference,
} from "../../shared/theme";

const OPTIONS: Array<{ id: ThemePreference; label: string; hint: string }> = [
  { id: "light", label: "Светлая", hint: "Чистый алебастр и холодный графит" },
  { id: "dark", label: "Тёмная", hint: "Обсидиановый графит и ночной сапфир" },
  { id: "system", label: "Системная", hint: "Подстраивается под тему устройства" },
];

export function ThemeSection() {
  const [preference, setPreference] = useState<ThemePreference>(readThemePreference);

  return (
    <div className="admin-stack admin-form-shell">
      <div className="admin-theme-grid" role="group" aria-label="Тема оформления">
        {OPTIONS.map((option) => {
          const active = preference === option.id;
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              className={`admin-theme-card${active ? " is-active" : ""}`}
              onClick={() => {
                setPreference(saveThemePreference(option.id));
                applyTheme(option.id);
              }}
            >
              <span className={`admin-theme-preview is-${option.id}`} aria-hidden="true" />
              <strong>{option.label}</strong>
              <small>{option.hint}</small>
            </button>
          );
        })}
      </div>
    </div>
  );
}
