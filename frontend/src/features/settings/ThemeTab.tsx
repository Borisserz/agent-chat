/** Appearance tab inside SettingsDialog. */

import { ThemePicker } from "./ThemePicker";
import { WinterSettingsCard } from "./WinterSettingsCard";

export function ThemeTab() {
  return (
    <div className="admin-stack">
      <ThemePicker />
      <WinterSettingsCard />
    </div>
  );
}
