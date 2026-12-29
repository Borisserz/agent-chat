/** Winter ambiance controls and live miniature SVG preview for Settings -> Appearance. */

import { useId, type KeyboardEvent } from "react";
import type { SnowIntensity } from "../../core/winter";
import { IconSnowflake } from "../../shared/ui/icons";
import { useWinter } from "../../shared/winter/useWinter";

const INTENSITY_OPTIONS: Array<{ id: SnowIntensity; label: string }> = [
  { id: "light", label: "Лёгкий" },
  { id: "medium", label: "Умеренный" },
  { id: "blizzard", label: "Метель" },
];

type PreviewFlake = {
  cx: number;
  cy: number;
  r: number;
  tier: SnowIntensity;
};

const PREVIEW_FLAKES: PreviewFlake[] = [
  { cx: 28, cy: 36, r: 1.8, tier: "light" },
  { cx: 74, cy: 52, r: 1.5, tier: "light" },
  { cx: 124, cy: 40, r: 2.0, tier: "light" },
  { cx: 176, cy: 58, r: 1.4, tier: "light" },
  { cx: 222, cy: 34, r: 1.9, tier: "light" },
  { cx: 268, cy: 46, r: 1.5, tier: "light" },
  { cx: 332, cy: 32, r: 1.8, tier: "light" },
  { cx: 52, cy: 68, r: 1.3, tier: "medium" },
  { cx: 98, cy: 28, r: 1.2, tier: "medium" },
  { cx: 150, cy: 44, r: 1.6, tier: "medium" },
  { cx: 202, cy: 26, r: 1.3, tier: "medium" },
  { cx: 246, cy: 62, r: 1.4, tier: "medium" },
  { cx: 292, cy: 28, r: 1.2, tier: "medium" },
  { cx: 344, cy: 54, r: 1.5, tier: "medium" },
  { cx: 18, cy: 54, r: 1.2, tier: "blizzard" },
  { cx: 62, cy: 30, r: 1.1, tier: "blizzard" },
  { cx: 112, cy: 64, r: 1.5, tier: "blizzard" },
  { cx: 138, cy: 24, r: 1.2, tier: "blizzard" },
  { cx: 164, cy: 36, r: 1.1, tier: "blizzard" },
  { cx: 192, cy: 70, r: 1.4, tier: "blizzard" },
  { cx: 234, cy: 48, r: 1.2, tier: "blizzard" },
  { cx: 258, cy: 22, r: 1.3, tier: "blizzard" },
  { cx: 318, cy: 46, r: 1.1, tier: "blizzard" },
  { cx: 350, cy: 24, r: 1.3, tier: "blizzard" },
];

const PREVIEW_BULBS = [
  { x: 34, y: 12, tone: "amber" },
  { x: 84, y: 17, tone: "cobalt" },
  { x: 134, y: 20, tone: "pearl" },
  { x: 180, y: 21, tone: "mint" },
  { x: 226, y: 20, tone: "cranberry" },
  { x: 276, y: 17, tone: "amber" },
  { x: 326, y: 12, tone: "cobalt" },
] as const;

function shouldShowFlake(tier: SnowIntensity, intensity: SnowIntensity): boolean {
  if (intensity === "blizzard") return true;
  if (intensity === "medium") return tier !== "blizzard";
  return tier === "light";
}

export function WinterSettingsCard() {
  const { winter, reducedMotion, setEnabled, setIntensity, setGarland, setSnowman } = useWinter();
  const garlandLabelId = useId();
  const snowmanLabelId = useId();

  const handleIntensityKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!winter.enabled) return;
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
      INTENSITY_OPTIONS.findIndex((option) => option.id === winter.intensity),
    );
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % INTENSITY_OPTIONS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + INTENSITY_OPTIONS.length) % INTENSITY_OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = INTENSITY_OPTIONS.length - 1;
    }
    const nextOption = INTENSITY_OPTIONS[nextIndex];
    if (!nextOption) return;
    setIntensity(nextOption.id);
    const radios = event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="radio"]:not(:disabled)',
    );
    radios[nextIndex]?.focus();
  };

  return (
    <section className="winter-settings-card" aria-label="Зимнее оформление">
      <div className="winter-settings-head">
        <div className="winter-settings-head-main">
          <span className="winter-settings-icon" aria-hidden="true">
            <IconSnowflake size={16} />
          </span>
          <div className="winter-settings-copy">
            <strong>Зимнее настроение</strong>
            <small>Снегопад, гирлянда и интерактивный снеговик</small>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={winter.enabled}
          aria-label="Включить зимнее настроение"
          className={`winter-switch${winter.enabled ? " is-on" : ""}`}
          onClick={() => setEnabled(!winter.enabled)}
        >
          <span className="winter-switch-thumb" aria-hidden="true" />
        </button>
      </div>

      <div
        className={`winter-settings-preview${winter.enabled ? "" : " is-off"}`}
        data-intensity={winter.intensity}
        aria-hidden="true"
      >
        <svg viewBox="0 0 360 88" preserveAspectRatio="xMidYMid slice" className="winter-preview-svg">
          {/* Subtle mock UI bars for scene grounding */}
          <rect x="20" y="42" width="68" height="6" rx="3" className="winter-preview-ui" />
          <rect x="20" y="54" width="112" height="6" rx="3" className="winter-preview-ui is-muted" />
          <rect x="20" y="66" width="84" height="6" rx="3" className="winter-preview-ui is-muted" />

          {/* Snowflakes layer */}
          {winter.enabled ? (
            <g className="winter-preview-snow">
              {PREVIEW_FLAKES.filter((flake) => shouldShowFlake(flake.tier, winter.intensity)).map(
                (flake, idx) => (
                  <circle
                    key={idx}
                    cx={flake.cx}
                    cy={flake.cy}
                    r={flake.r}
                    className={`winter-preview-flake${flake.tier === "light" ? " is-near" : ""}`}
                  />
                ),
              )}
              {winter.intensity === "blizzard" ? (
                <g className="winter-preview-wind">
                  <line x1="44" y1="40" x2="62" y2="45" />
                  <line x1="158" y1="28" x2="180" y2="34" />
                  <line x1="216" y1="54" x2="236" y2="59" />
                </g>
              ) : null}
            </g>
          ) : null}

          {/* Fairy-light garland strand */}
          {winter.enabled && winter.garland ? (
            <g className="winter-preview-garland">
              <path
                d="M 0 6 Q 180 34 360 6"
                fill="none"
                className="winter-preview-wire"
              />
              {PREVIEW_BULBS.map((bulb) => (
                <g key={bulb.x} transform={`translate(${bulb.x}, ${bulb.y})`}>
                  <rect x="-2" y="-1" width="4" height="3.2" rx="0.8" className="winter-preview-socket" />
                  <path
                    d="M 0 2.2 C 2.4 3.8 2.8 7 0 8.8 C -2.8 7 -2.4 3.8 0 2.2 Z"
                    className={`winter-preview-bulb is-${bulb.tone}`}
                  />
                </g>
              ))}
            </g>
          ) : null}

          {/* Mini snow mound + snowman silhouette */}
          {winter.enabled && winter.snowman ? (
            <g className="winter-preview-snowman">
              <ellipse cx="304" cy="84" rx="34" ry="9" className="winter-preview-mound" />
              <circle cx="304" cy="69" r="11.5" className="winter-preview-snow-body" />
              <circle cx="304" cy="51" r="8.2" className="winter-preview-snow-body" />
              {/* Beanie */}
              <path
                d="M 296.5 47.5 C 296.5 40.5 311.5 40.5 311.5 47.5 Z"
                className="winter-preview-beanie"
              />
              <circle cx="304" cy="40.5" r="2.2" className="winter-preview-pom" />
              {/* Scarf */}
              <rect x="297.5" y="57" width="13" height="3.6" rx="1.8" className="winter-preview-scarf" />
              <path d="M 307 59.5 L 311 66 L 308 67.2 L 304.8 60.2 Z" className="winter-preview-scarf" />
              {/* Eyes + carrot */}
              <circle cx="301.2" cy="50.5" r="1" className="winter-preview-eye" />
              <circle cx="306.8" cy="50.5" r="1" className="winter-preview-eye" />
              <path d="M 304 52.3 L 310.2 53.6 L 304 54.4 Z" className="winter-preview-carrot" />
            </g>
          ) : null}
        </svg>
      </div>

      <div className={`winter-settings-controls${winter.enabled ? "" : " is-disabled"}`}>
        <div className="winter-settings-row">
          <span className="winter-settings-label">Снегопад</span>
          <div
            className="winter-seg"
            role="radiogroup"
            aria-label="Интенсивность снегопада"
            onKeyDown={handleIntensityKeyDown}
          >
            {INTENSITY_OPTIONS.map((option) => {
              const active = winter.intensity === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active && winter.enabled ? 0 : -1}
                  disabled={!winter.enabled}
                  className={`winter-seg-btn${active ? " is-active" : ""}`}
                  onClick={() => setIntensity(option.id)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="winter-settings-row">
          <span id={garlandLabelId} className="winter-settings-label">
            Гирлянда под шапкой
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={winter.garland}
            aria-labelledby={garlandLabelId}
            disabled={!winter.enabled}
            className={`winter-switch${winter.garland ? " is-on" : ""}`}
            onClick={() => setGarland(!winter.garland)}
          >
            <span className="winter-switch-thumb" aria-hidden="true" />
          </button>
        </div>

        <div className="winter-settings-row">
          <span id={snowmanLabelId} className="winter-settings-label">
            Интерактивный снеговик
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={winter.snowman}
            aria-labelledby={snowmanLabelId}
            disabled={!winter.enabled}
            className={`winter-switch${winter.snowman ? " is-on" : ""}`}
            onClick={() => setSnowman(!winter.snowman)}
          >
            <span className="winter-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>

      {reducedMotion ? (
        <p className="winter-settings-note">
          В системе включено уменьшение движения — показан спокойный режим без анимации.
        </p>
      ) : null}
    </section>
  );
}
