import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from "react";
import { dispatchSnowBurst } from "./snowEngine";
import { useWinter } from "./useWinter";
import "../../styles/winter.css";

type SnowmanOutfit = "beanie" | "tophat" | "earmuffs" | "lantern";
type FamilyCount = 1 | 2 | 3;

const OUTFITS: readonly SnowmanOutfit[] = [
  "beanie",
  "tophat",
  "earmuffs",
  "lantern",
];

const OUTFIT_LABELS: Record<SnowmanOutfit, string> = {
  beanie: "синяя вязаная шапка",
  tophat: "цилиндр с пряжкой",
  earmuffs: "бордовые наушники",
  lantern: "шапка с фонариком",
};

const EYE_MAX_OFFSET = 1.8;
const EYE_SENSITIVITY_PX = 240;

const BUTTON_STYLES: Record<
  SnowmanOutfit,
  { fill: string; stroke: string; glint: string }
> = {
  beanie: { fill: "#1f293b", stroke: "#0e1522", glint: "#93b4f5" },
  tophat: { fill: "#28303d", stroke: "#0e1218", glint: "#f5c97a" },
  earmuffs: { fill: "#6e2433", stroke: "#3b111a", glint: "#f7a8b4" },
  lantern: { fill: "#1d2f4c", stroke: "#0d1626", glint: "#f8d38d" },
};

const SCARF_STYLES: Record<
  SnowmanOutfit,
  { main: string; stripe: string; trim: string; shade: string; stars?: boolean }
> = {
  beanie: {
    main: "#2a5dcc",
    stripe: "#dce8ff",
    trim: "#1d4194",
    shade: "#16306e",
  },
  tophat: {
    main: "#455269",
    stripe: "#d7e1ef",
    trim: "#2d3748",
    shade: "#1f2735",
  },
  earmuffs: {
    main: "#b03246",
    stripe: "#f6e7e0",
    trim: "#822030",
    shade: "#5e1522",
  },
  lantern: {
    main: "#243b61",
    stripe: "#f3c778",
    trim: "#162640",
    shade: "#0f1a2d",
    stars: true,
  },
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function getElementCenter(el: Element): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function joinClasses(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(" ");
}

function nextOutfit(current: SnowmanOutfit): SnowmanOutfit {
  const idx = OUTFITS.indexOf(current);
  return OUTFITS[(idx + 1) % OUTFITS.length];
}

function SnowmanHeadgear({
  outfit,
  gradPrefix,
}: {
  outfit: SnowmanOutfit;
  gradPrefix: string;
}): ReactElement {
  if (outfit === "tophat") {
    return (
      <g className="winter-snowman-hat-art winter-snowman-hat-tophat">
        {/* Crown */}
        <path
          d="M80 39 L81.8 18.5 Q92 15.5 102.2 18.5 L104 39 Z"
          fill={`url(#${gradPrefix}-tophat)`}
          stroke="#10151f"
          strokeWidth="1.05"
          strokeLinejoin="round"
        />
        {/* Subtle top rim highlight */}
        <ellipse
          cx="92"
          cy="18.6"
          rx="10.2"
          ry="2.2"
          fill="#3c485e"
          stroke="#10151f"
          strokeWidth="0.9"
        />
        <ellipse cx="89.5" cy="18.2" rx="4.5" ry="0.8" fill="#8ca2c9" opacity="0.45" />
        {/* Velvet ribbon band */}
        <path
          d="M80.5 32.8 Q92 35.1 103.5 32.8 L103.9 37.6 Q92 39.8 80.1 37.6 Z"
          fill="#5f2131"
          stroke="#2f0d16"
          strokeWidth="0.7"
        />
        {/* Warm amber metallic buckle */}
        <rect
          x="88.8"
          y="33.1"
          width="6.4"
          height="5.2"
          rx="1.1"
          fill="none"
          stroke="#f6c478"
          strokeWidth="1.5"
        />
        <line
          x1="92"
          y1="33.2"
          x2="92"
          y2="38.2"
          stroke="#b87a24"
          strokeWidth="0.9"
        />
        {/* Brim */}
        <ellipse
          cx="92"
          cy="38.9"
          rx="17.8"
          ry="3.9"
          fill={`url(#${gradPrefix}-tophat)`}
          stroke="#0f141e"
          strokeWidth="1.1"
        />
        {/* Light snow dusting on brim */}
        <path
          d="M78 37.9 Q83 36.4 88 37.4 Q91 37.9 85 38.6 Q79 38.8 78 37.9 Z"
          fill="#eef4ff"
          opacity="0.9"
        />
        <circle cx="101.5" cy="37.4" r="1.1" fill="#eef4ff" opacity="0.8" />
        {/* Crown sheen */}
        <path
          d="M84.2 21.5 L83.4 31.2"
          stroke="#9bb2da"
          strokeWidth="1.15"
          strokeLinecap="round"
          opacity="0.35"
        />
      </g>
    );
  }

  if (outfit === "earmuffs") {
    return (
      <g className="winter-snowman-hat-art winter-snowman-hat-earmuffs">
        {/* Soft snow puff resting on crown */}
        <path
          d="M86 38.5 Q92 34.8 98 38.5"
          fill="none"
          stroke="#d8e5f7"
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity="0.55"
        />
        {/* Knitted headband arc */}
        <path
          d="M78.2 47.5 C77.6 33.2 106.4 33.2 105.8 47.5"
          fill="none"
          stroke="#8a2334"
          strokeWidth="4.2"
          strokeLinecap="round"
        />
        <path
          d="M79.2 46.8 C78.6 34.6 105.4 34.6 104.8 46.8"
          fill="none"
          stroke="#d35568"
          strokeWidth="1.4"
          strokeDasharray="2.5 2.4"
          strokeLinecap="round"
        />
        {/* Left muff */}
        <ellipse
          cx="78.8"
          cy="49.2"
          rx="4.2"
          ry="5.5"
          fill="#f6ece8"
          stroke="#b8a5a1"
          strokeWidth="0.9"
        />
        <ellipse
          cx="77.6"
          cy="49.2"
          rx="3.9"
          ry="5.1"
          fill={`url(#${gradPrefix}-cranberry)`}
          stroke="#6b1826"
          strokeWidth="0.95"
        />
        <ellipse
          cx="76.5"
          cy="47.4"
          rx="1.2"
          ry="1.8"
          fill="#f7a8b4"
          opacity="0.55"
        />
        {/* Right muff */}
        <ellipse
          cx="105.2"
          cy="49.2"
          rx="4.2"
          ry="5.5"
          fill="#f6ece8"
          stroke="#b8a5a1"
          strokeWidth="0.9"
        />
        <ellipse
          cx="106.4"
          cy="49.2"
          rx="3.9"
          ry="5.1"
          fill={`url(#${gradPrefix}-cranberry)`}
          stroke="#6b1826"
          strokeWidth="0.95"
        />
        <ellipse
          cx="105.5"
          cy="47.4"
          rx="1.2"
          ry="1.8"
          fill="#f7a8b4"
          opacity="0.55"
        />
      </g>
    );
  }

  if (outfit === "lantern") {
    return (
      <g className="winter-snowman-hat-art winter-snowman-hat-explorer">
        {/* Back crown */}
        <path
          d="M78 40.5 C78 27.5 106 27.5 106 40.5 Z"
          fill={`url(#${gradPrefix}-explorer)`}
          stroke="#0e1726"
          strokeWidth="1.05"
          strokeLinejoin="round"
        />
        {/* Subtle quilted seam lines */}
        <path
          d="M92 29.8 L92 37.8"
          stroke="#4e6b9c"
          strokeWidth="0.9"
          opacity="0.65"
        />
        <path
          d="M84.5 31.6 Q86 35 85 38"
          stroke="#4e6b9c"
          strokeWidth="0.85"
          fill="none"
          opacity="0.5"
        />
        <path
          d="M99.5 31.6 Q98 35 99 38"
          stroke="#4e6b9c"
          strokeWidth="0.85"
          fill="none"
          opacity="0.5"
        />
        {/* Side ear-flap hint */}
        <path
          d="M77.6 39.2 L75.2 48.2 Q76.8 50.8 79.4 49 L80.5 41.2 Z"
          fill="#1b2c47"
          stroke="#0d1522"
          strokeWidth="0.9"
          strokeLinejoin="round"
        />
        <path
          d="M106.4 39.2 L108.8 48.2 Q107.2 50.8 104.6 49 L103.5 41.2 Z"
          fill="#1b2c47"
          stroke="#0d1522"
          strokeWidth="0.9"
          strokeLinejoin="round"
        />
        {/* Shearling trim band */}
        <path
          d="M77.2 38.4 Q92 35.8 106.8 38.4 Q107.5 41.8 105.2 42.3 Q92 39.8 78.8 42.3 Q76.5 41.8 77.2 38.4 Z"
          fill="#eef2f8"
          stroke="#9aaac2"
          strokeWidth="0.95"
        />
        {/* Small front visor rim */}
        <path
          d="M82.4 40.6 Q92 38.4 101.6 40.6 Q99.6 43.2 92 42.6 Q84.4 43.2 82.4 40.6 Z"
          fill="#1a2a45"
          stroke="#0e1726"
          strokeWidth="0.9"
        />
        {/* Small warm brass badge pin */}
        <circle cx="98.6" cy="34.2" r="2" fill="#f6c478" stroke="#9e6d21" strokeWidth="0.7" />
        <circle cx="98.1" cy="33.7" r="0.6" fill="#fff5dd" />
      </g>
    );
  }

  // Default: Steel Cobalt ribbed knit beanie with pom-pom
  return (
    <g className="winter-snowman-hat-art winter-snowman-hat-beanie">
      {/* Knit dome */}
      <path
        d="M78.6 39.5 C78.2 25.2 105.8 25.2 105.4 39.5 Z"
        fill={`url(#${gradPrefix}-beanie)`}
        stroke="#173473"
        strokeWidth="1.05"
        strokeLinejoin="round"
      />
      {/* Dome rib stitching */}
      <path
        d="M84 37.8 C84.2 31.2 86.2 28.4 88 27.6"
        fill="none"
        stroke="#86aef7"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.45"
      />
      <path
        d="M92 36.8 L92 27.4"
        fill="none"
        stroke="#16306e"
        strokeWidth="0.95"
        opacity="0.45"
      />
      <path
        d="M99.8 37.8 C99.6 31.2 97.6 28.4 95.8 27.6"
        fill="none"
        stroke="#16306e"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.4"
      />
      {/* Folded ribbed cuff */}
      <path
        d="M76.5 36.8 Q92 33.4 107.5 36.8 Q108.4 40.4 106.2 41.6 Q92 38.4 77.8 41.6 Q75.6 40.4 76.5 36.8 Z"
        fill={`url(#${gradPrefix}-beanie-cuff)`}
        stroke="#16316e"
        strokeWidth="1.05"
        strokeLinejoin="round"
      />
      {/* Cuff vertical ribs */}
      <path
        d="M81 36.6 L81.2 40.2 M85 35.8 L85.1 39.6 M89 35.3 L89 39.2 M93 35.2 L93 39.1 M97 35.5 L97 39.4 M101 36.1 L100.9 39.9 M104.5 36.9 L104.2 40.5"
        stroke="#a8c7fc"
        strokeWidth="0.85"
        strokeLinecap="round"
        opacity="0.5"
      />
      {/* Fluffy pearl pom-pom */}
      <g className="winter-snowman-pom">
        <circle
          cx="92"
          cy="24.2"
          r="5.2"
          fill={`url(#${gradPrefix}-snow-ball)`}
          stroke="#7f9bc2"
          strokeWidth="1"
        />
        <circle cx="90.2" cy="22.4" r="1.4" fill="#ffffff" opacity="0.9" />
      </g>
    </g>
  );
}

function SnowmanScarf({ outfit }: { outfit: SnowmanOutfit }): ReactElement {
  const palette = SCARF_STYLES[outfit];
  return (
    <g className="winter-snowman-scarf">
      {/* Subtle drop shadow under neck wrap */}
      <path
        d="M78 62.6 Q92 67.4 106 62.6 Q105.5 65.4 92 69.2 Q78.5 65.4 78 62.6 Z"
        fill="#39527a"
        opacity="0.18"
      />
      {/* Fluttering tail */}
      <g className="winter-snowman-scarf-tail">
        <path
          d="M99 63.2 L105.6 81.4 Q103 83.6 97.4 82.2 L94.2 65 Z"
          fill={palette.main}
          stroke={palette.shade}
          strokeWidth="0.95"
          strokeLinejoin="round"
        />
        {/* Stripes on tail */}
        <path
          d="M95.6 70.6 L101.8 69.2 L102.7 72 L96.3 73.5 Z"
          fill={palette.stripe}
          opacity="0.92"
        />
        <path
          d="M96.8 76.4 L103.8 74.9 L104.7 77.5 L97.3 79.1 Z"
          fill={palette.stripe}
          opacity="0.92"
        />
        {palette.stars ? (
          <path
            d="M100.4 73.3 L101 74.6 L102.3 75.1 L101 75.6 L100.4 76.9 L99.8 75.6 L98.5 75.1 L99.8 74.6 Z"
            fill="#fff4d2"
            opacity="0.9"
          />
        ) : null}
        {/* Fringes */}
        <path
          d="M98 82.2 L97.4 85.4 M100.3 82.6 L100 86.1 M102.6 82.5 L102.7 85.9 M104.8 81.6 L105.4 84.8"
          stroke={palette.trim}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </g>
      {/* Neck wrap collar */}
      <path
        d="M78 58.6 Q92 64.2 106 58.6 Q108.2 61.6 105.8 64.4 Q92 69.4 78.2 64.4 Q75.8 61.6 78 58.6 Z"
        fill={palette.main}
        stroke={palette.shade}
        strokeWidth="1"
        strokeLinejoin="round"
      />
      {/* Collar stripes */}
      <path
        d="M83 60.7 L84.5 65.8 M90.8 62.1 L90.8 67.1 M98.5 61.3 L97.6 66.2"
        stroke={palette.stripe}
        strokeWidth="2.1"
        strokeLinecap="round"
        opacity="0.88"
      />
      {palette.stars ? (
        <>
          <circle cx="87.2" cy="63.8" r="0.85" fill="#fff4d2" />
          <circle cx="94.8" cy="64.1" r="0.85" fill="#fff4d2" />
        </>
      ) : null}
      {/* Collar knot */}
      <rect
        x="95.4"
        y="61.2"
        width="6.4"
        height="5.4"
        rx="2.1"
        fill={palette.trim}
        stroke={palette.shade}
        strokeWidth="0.9"
      />
    </g>
  );
}

function MicroLantern({ gradPrefix }: { gradPrefix: string }): ReactElement {
  return (
    <g className="winter-snowman-lantern" transform="translate(124.2 62.2)">
      {/* Ambient warm radial glow */}
      <circle
        className="winter-snowman-lantern-aura"
        cx="0"
        cy="10"
        r="14"
        fill={`url(#${gradPrefix}-lantern-glow)`}
      />
      {/* Wire handle */}
      <path
        d="M-3 3.2 C-3.2 -1.2 3.2 -1.2 3 3.2"
        fill="none"
        stroke="#4f3d28"
        strokeWidth="1"
      />
      {/* Top cap */}
      <path
        d="M-4.2 4.8 Q0 2.4 4.2 4.8 L3.6 5.9 L-3.6 5.9 Z"
        fill="#3a332e"
        stroke="#1b1714"
        strokeWidth="0.8"
        strokeLinejoin="round"
      />
      {/* Warm glass chamber */}
      <rect
        x="-3.6"
        y="5.9"
        width="7.2"
        height="7.6"
        rx="1.2"
        fill={`url(#${gradPrefix}-lantern-glass)`}
        stroke="#5c3e1e"
        strokeWidth="0.85"
      />
      {/* Glass cage ribs */}
      <line x1="0" y1="5.9" x2="0" y2="13.5" stroke="#5c3e1e" strokeWidth="0.6" opacity="0.6" />
      {/* Tiny flame core */}
      <path
        className="winter-snowman-lantern-flame"
        d="M0 7.7 C1.4 9.5 1.3 11.4 0 11.9 C-1.3 11.4 -1.4 9.5 0 7.7 Z"
        fill="#fff8dc"
      />
      {/* Base */}
      <rect
        x="-4.2"
        y="13.4"
        width="8.4"
        height="1.9"
        rx="0.9"
        fill="#3a332e"
        stroke="#1b1714"
        strokeWidth="0.75"
      />
    </g>
  );
}

function CompanionMedium({
  gradPrefix,
  eyeGroupRef,
}: {
  gradPrefix: string;
  eyeGroupRef: (node: SVGGElement | null) => void;
}): ReactElement {
  return (
    <g
      className="winter-snowman-companion winter-snowman-companion-left"
      transform="translate(0 0)"
    >
      {/* Contact shadow */}
      <ellipse
        cx="38"
        cy="121.5"
        rx="16.5"
        ry="3.6"
        className="winter-snowman-ground-shadow"
        fill={`url(#${gradPrefix}-shadow)`}
      />
      {/* Left twig arm */}
      <g stroke="#6b4d38" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M29 90 L19.5 84.5" />
        <path d="M22.5 86.2 L19.2 81.2" strokeWidth="1.3" />
      </g>
      {/* Right twig arm reaching gently */}
      <g stroke="#6b4d38" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M47.2 89.2 L56.8 83.2" />
        <path d="M53.8 85.1 L56.4 80.5" strokeWidth="1.3" />
      </g>
      {/* Bottom snowball */}
      <ellipse
        cx="38"
        cy="108.5"
        rx="14.5"
        ry="12.5"
        className="winter-snowman-snow"
        fill={`url(#${gradPrefix}-snow-ball)`}
        stroke="#7f9bc2"
        strokeWidth="1.1"
      />
      <path
        d="M27.6 101.6 A12.5 10.6 0 0 1 39 97.6"
        fill="none"
        className="winter-snowman-rim"
        stroke="#ffffff"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.7"
      />
      {/* Torso */}
      <ellipse
        cx="38"
        cy="91.2"
        rx="10.8"
        ry="9.6"
        className="winter-snowman-snow"
        fill={`url(#${gradPrefix}-snow-ball)`}
        stroke="#7f9bc2"
        strokeWidth="1.05"
      />
      <circle cx="38" cy="91.2" r="1.4" fill="#6e2433" />
      <circle cx="38" cy="96.6" r="1.4" fill="#6e2433" />
      {/* Mini cranberry-cream scarf */}
      <path
        d="M29.8 82.8 Q38 86 46.2 82.8 Q47 84.8 45.4 86.2 Q38 88.8 30.6 86.2 Q29 84.8 29.8 82.8 Z"
        fill="#b03246"
        stroke="#5e1522"
        strokeWidth="0.8"
      />
      <path
        d="M32.8 84.4 L33.6 87.2 M42.8 84.4 L42 87.2"
        stroke="#f6e7e0"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M34.6 86 L31.2 95.8 Q34 97 36.8 95.5 L38.4 86.5 Z"
        fill="#b03246"
        stroke="#5e1522"
        strokeWidth="0.8"
      />
      <path d="M33.2 91.2 L37.3 90.4 L36.9 92.4 L32.6 93.2 Z" fill="#f6e7e0" />
      {/* Head */}
      <ellipse
        cx="39"
        cy="75.5"
        rx="9.5"
        ry="8.7"
        className="winter-snowman-snow"
        fill={`url(#${gradPrefix}-snow-ball)`}
        stroke="#7f9bc2"
        strokeWidth="1.05"
      />
      {/* Cozy cranberry earmuffs */}
      <path
        d="M29.6 74.8 C29.4 64.5 48.6 64.5 48.4 74.8"
        fill="none"
        stroke="#8a2334"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <ellipse cx="29.4" cy="75.6" rx="3" ry="4" fill="#c74358" stroke="#6b1826" strokeWidth="0.8" />
      <ellipse cx="48.6" cy="75.6" rx="3" ry="4" fill="#c74358" stroke="#6b1826" strokeWidth="0.8" />
      {/* Rosy cheeks */}
      <ellipse cx="34.2" cy="77.9" rx="2" ry="1.1" fill="#f28482" opacity="0.52" />
      <ellipse cx="44.2" cy="77.7" rx="2" ry="1.1" fill="#f28482" opacity="0.52" />
      {/* Eyes tracking cursor */}
      <g ref={eyeGroupRef}>
        <circle cx="36" cy="74.6" r="1.35" fill="#182030" />
        <circle cx="42.4" cy="74.4" r="1.35" fill="#182030" />
        <circle cx="36.4" cy="74.1" r="0.45" fill="#ffffff" />
        <circle cx="42.8" cy="73.9" r="0.45" fill="#ffffff" />
      </g>
      {/* Tiny carrot nose */}
      <path
        d="M39.3 75.8 L45.2 77 L39.2 77.9 Z"
        fill={`url(#${gradPrefix}-carrot)`}
        stroke="#a8430b"
        strokeWidth="0.55"
        strokeLinejoin="round"
      />
      {/* Smile */}
      <g fill="#232c3d">
        <circle cx="36.6" cy="79.7" r="0.65" />
        <circle cx="38.7" cy="80.5" r="0.65" />
        <circle cx="41.1" cy="80.3" r="0.65" />
        <circle cx="42.9" cy="79.4" r="0.65" />
      </g>
    </g>
  );
}

function CompanionBaby({
  gradPrefix,
  eyeGroupRef,
}: {
  gradPrefix: string;
  eyeGroupRef: (node: SVGGElement | null) => void;
}): ReactElement {
  return (
    <g className="winter-snowman-companion winter-snowman-companion-right">
      {/* Contact shadow */}
      <ellipse
        cx="146"
        cy="121.8"
        rx="13.2"
        ry="3.1"
        className="winter-snowman-ground-shadow"
        fill={`url(#${gradPrefix}-shadow)`}
      />
      {/* Tiny raised twig arms */}
      <g stroke="#6b4d38" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
        <path d="M137.4 106 L130.5 100.2" />
        <path d="M133.2 102.5 L132.4 98.4" strokeWidth="1.15" />
        <path d="M154.6 106.2 L161.4 99.6" />
        <path d="M158.6 102.2 L161.6 102.6" strokeWidth="1.15" />
      </g>
      {/* Bottom snowball */}
      <ellipse
        cx="146"
        cy="112"
        rx="11.2"
        ry="9.6"
        className="winter-snowman-snow"
        fill={`url(#${gradPrefix}-snow-ball)`}
        stroke="#7f9bc2"
        strokeWidth="1.05"
      />
      <circle cx="146" cy="111.5" r="1.15" fill="#1f293b" />
      <circle cx="146" cy="115.6" r="1.15" fill="#1f293b" />
      {/* Mini cobalt scarf */}
      <path
        d="M139 102.4 Q146 105.2 153 102.4 Q153.6 104 152.2 105.2 Q146 107.6 139.8 105.2 Q138.4 104 139 102.4 Z"
        fill="#2a5dcc"
        stroke="#16306e"
        strokeWidth="0.7"
      />
      <path
        d="M148.6 105.4 L151.6 112.2 L147.6 112.4 L146 105.6 Z"
        fill="#2a5dcc"
        stroke="#16306e"
        strokeWidth="0.65"
      />
      <path d="M147.4 108.8 L150.3 108.5 L150.9 110.1 L147.6 110.5 Z" fill="#dce8ff" />
      {/* Head */}
      <ellipse
        cx="145.6"
        cy="96.6"
        rx="8.4"
        ry="7.6"
        className="winter-snowman-snow"
        fill={`url(#${gradPrefix}-snow-ball)`}
        stroke="#7f9bc2"
        strokeWidth="1.05"
      />
      {/* Cute pom-pom beanie */}
      <path
        d="M137.4 91.2 C137.6 82.8 153.6 82.8 153.8 91.2 Z"
        fill={`url(#${gradPrefix}-beanie)`}
        stroke="#16316e"
        strokeWidth="0.85"
      />
      <path
        d="M136.4 89.8 Q145.6 87.6 154.8 89.8 Q155.3 92.2 153.8 92.6 Q145.6 90.6 137.4 92.6 Q135.9 92.2 136.4 89.8 Z"
        fill={`url(#${gradPrefix}-beanie-cuff)`}
        stroke="#16316e"
        strokeWidth="0.8"
      />
      <circle
        cx="145.6"
        cy="82.4"
        r="3.2"
        fill={`url(#${gradPrefix}-snow-ball)`}
        stroke="#7f9bc2"
        strokeWidth="0.8"
      />
      {/* Rosy cheeks */}
      <ellipse cx="141.2" cy="98.6" rx="1.8" ry="1" fill="#f28482" opacity="0.55" />
      <ellipse cx="149.8" cy="98.6" rx="1.8" ry="1" fill="#f28482" opacity="0.55" />
      {/* Eyes tracking cursor */}
      <g ref={eyeGroupRef}>
        <circle cx="142.8" cy="95.8" r="1.25" fill="#182030" />
        <circle cx="148.2" cy="95.8" r="1.25" fill="#182030" />
        <circle cx="143.1" cy="95.3" r="0.42" fill="#ffffff" />
        <circle cx="148.5" cy="95.3" r="0.42" fill="#ffffff" />
      </g>
      {/* Cute tiny nose */}
      <path
        d="M145.2 96.8 L140.4 98.1 L145.2 98.7 Z"
        fill={`url(#${gradPrefix}-carrot)`}
        stroke="#a8430b"
        strokeWidth="0.5"
        strokeLinejoin="round"
      />
      {/* Big cheerful smile */}
      <g fill="#232c3d">
        <circle cx="143.2" cy="100.2" r="0.6" />
        <circle cx="145.4" cy="100.9" r="0.6" />
        <circle cx="147.8" cy="100.3" r="0.6" />
      </g>
    </g>
  );
}

function FrostOrbitStars(): ReactElement {
  return (
    <g className="winter-snowman-orbit" aria-hidden="true">
      <g className="winter-snowman-orbit-star is-s1">
        <path
          d="M78 14 L79.1 17.1 L82.2 18.2 L79.1 19.3 L78 22.4 L76.9 19.3 L73.8 18.2 L76.9 17.1 Z"
          fill="#8eb4fa"
          stroke="#4c7ee0"
          strokeWidth="0.5"
        />
      </g>
      <g className="winter-snowman-orbit-star is-s2">
        <path
          d="M92 6 L92.9 8.6 L95.5 9.5 L92.9 10.4 L92 13 L91.1 10.4 L88.5 9.5 L91.1 8.6 Z"
          fill="#f6c478"
          stroke="#c9933a"
          strokeWidth="0.45"
        />
      </g>
      <g className="winter-snowman-orbit-star is-s3">
        <path
          d="M106 15 L106.9 17.5 L109.4 18.4 L106.9 19.3 L106 21.8 L105.1 19.3 L102.6 18.4 L105.1 17.5 Z"
          fill="#dce8ff"
          stroke="#6b9bf5"
          strokeWidth="0.45"
        />
      </g>
    </g>
  );
}

export function WinterSnowman(props: {
  variant: "hero" | "corner";
  busy?: boolean;
  messageCount?: number;
}): ReactElement | null {
  const { variant, busy = false, messageCount } = props;
  const { winter, reducedMotion } = useWinter();

  const rawId = useId();
  const gradPrefix = `wm-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const [outfit, setOutfit] = useState<SnowmanOutfit>("beanie");
  const [familyCount, setFamilyCount] = useState<FamilyCount>(1);
  const [bouncing, setBouncing] = useState(false);
  const [hatTipping, setHatTipping] = useState(false);
  const [noseWiggling, setNoseWiggling] = useState(false);
  const [blushing, setBlushing] = useState(false);
  const [waving, setWaving] = useState(false);
  const [poofing, setPoofing] = useState(false);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const mainEyesRef = useRef<SVGGElement | null>(null);
  const leftEyesRef = useRef<SVGGElement | null>(null);
  const rightEyesRef = useRef<SVGGElement | null>(null);

  const timersRef = useRef<Map<string, number>>(new Map());
  const rafRestartRefs = useRef<Map<string, number>>(new Map());
  const prevMsgCountRef = useRef<number | undefined>(messageCount);

  const clearScheduled = useCallback(() => {
    for (const id of timersRef.current.values()) {
      window.clearTimeout(id);
    }
    timersRef.current.clear();
    for (const id of rafRestartRefs.current.values()) {
      window.cancelAnimationFrame(id);
    }
    rafRestartRefs.current.clear();
  }, []);

  useEffect(() => clearScheduled, [clearScheduled]);

  const pulse = useCallback(
    (
      key: string,
      setter: (value: boolean) => void,
      durationMs: number,
    ) => {
      if (reducedMotion) return;

      const prevTimer = timersRef.current.get(key);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      const prevRaf = rafRestartRefs.current.get(key);
      if (prevRaf !== undefined) {
        window.cancelAnimationFrame(prevRaf);
      }

      setter(false);
      const rafId = window.requestAnimationFrame(() => {
        rafRestartRefs.current.delete(key);
        setter(true);
        const timeoutId = window.setTimeout(() => {
          timersRef.current.delete(key);
          setter(false);
        }, durationMs);
        timersRef.current.set(key, timeoutId);
      });
      rafRestartRefs.current.set(key, rafId);
    },
    [reducedMotion],
  );

  // React cheerfully when a new message arrives in corner mode.
  useEffect(() => {
    const prev = prevMsgCountRef.current;
    prevMsgCountRef.current = messageCount;
    if (
      variant === "corner" &&
      prev !== undefined &&
      messageCount !== undefined &&
      messageCount > prev &&
      winter.enabled &&
      winter.snowman &&
      !reducedMotion
    ) {
      pulse("wave", setWaving, 760);
      pulse("bounce", setBouncing, 620);
    }
  }, [messageCount, variant, winter.enabled, winter.snowman, reducedMotion, pulse]);

  // Smooth passive cursor eye tracking clamped within ±1.8 SVG units (0 re-renders).
  useEffect(() => {
    if (!winter.enabled || !winter.snowman) return;

    const applyTransform = (x: number, y: number) => {
      const value =
        Math.abs(x) < 0.01 && Math.abs(y) < 0.01
          ? ""
          : `translate(${x.toFixed(2)} ${y.toFixed(2)})`;
      if (mainEyesRef.current) mainEyesRef.current.setAttribute("transform", value);
      if (leftEyesRef.current) leftEyesRef.current.setAttribute("transform", value);
      if (rightEyesRef.current) rightEyesRef.current.setAttribute("transform", value);
    };

    if (reducedMotion) {
      applyTransform(0, 0);
      return;
    }

    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let rafId = 0;

    const tick = () => {
      curX += (targetX - curX) * 0.16;
      curY += (targetY - curY) * 0.16;
      applyTransform(curX, curY);

      if (Math.abs(targetX - curX) > 0.02 || Math.abs(targetY - curY) > 0.02) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        curX = targetX;
        curY = targetY;
        applyTransform(curX, curY);
        rafId = 0;
      }
    };

    const schedule = () => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    let cachedRect: DOMRect | null = svgRef.current?.getBoundingClientRect() ?? null;
    const updateRect = () => {
      cachedRect = svgRef.current?.getBoundingClientRect() ?? null;
    };
    const resizeObserver =
      typeof ResizeObserver !== "undefined" && svgRef.current
        ? new ResizeObserver(updateRect)
        : null;
    if (resizeObserver && svgRef.current) {
      resizeObserver.observe(svgRef.current);
    }

    const onPointerMove = (e: PointerEvent) => {
      const rect = cachedRect;
      if (!rect || rect.width === 0 || rect.height === 0) return;

      // Approximate eye center (slightly above vertical midpoint of snowman).
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.36;
      const dx = (e.clientX - cx) / EYE_SENSITIVITY_PX;
      const dy = (e.clientY - cy) / EYE_SENSITIVITY_PX;

      targetX = clamp(dx * EYE_MAX_OFFSET, -EYE_MAX_OFFSET, EYE_MAX_OFFSET);
      targetY = clamp(dy * EYE_MAX_OFFSET, -EYE_MAX_OFFSET, EYE_MAX_OFFSET);
      schedule();
    };

    const onPointerLeave = () => {
      targetX = 0;
      targetY = 0;
      schedule();
    };

    window.addEventListener("resize", updateRect, { passive: true });
    window.addEventListener("scroll", updateRect, { passive: true, capture: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { passive: true });

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateRect);
      window.removeEventListener("scroll", updateRect, { capture: true });
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      applyTransform(0, 0);
    };
  }, [winter.enabled, winter.snowman, reducedMotion]);

  if (!winter.enabled || !winter.snowman) {
    return null;
  }

  const buttonStyle = BUTTON_STYLES[outfit];
  const isHero = variant === "hero";
  const viewBox = isHero ? "0 0 184 136" : "46 0 92 130";

  const triggerBodyAction = (x: number, y: number) => {
    setOutfit((prev) => nextOutfit(prev));
    pulse("bounce", setBouncing, 620);
    pulse("wave", setWaving, 760);
    dispatchSnowBurst(x, y, 18, 175);
  };

  const triggerHatAction = (x: number, y: number) => {
    pulse("hat", setHatTipping, 580);
    dispatchSnowBurst(x, y, 14, 150);
  };

  const triggerNoseAction = (x: number, y: number) => {
    pulse("nose", setNoseWiggling, 520);
    pulse("blush", setBlushing, 900);
    pulse("bounce", setBouncing, 480);
    dispatchSnowBurst(x, y, 8, 110);
  };

  const triggerMoundAction = (x: number, y: number) => {
    if (familyCount < 3) {
      setFamilyCount((prev) => (prev === 1 ? 2 : 3));
      dispatchSnowBurst(x, y, 22, 185);
    } else {
      setPoofing(true);
      dispatchSnowBurst(x, y, 28, 230);
      const prevTimer = timersRef.current.get("poof");
      if (prevTimer !== undefined) window.clearTimeout(prevTimer);
      if (reducedMotion) {
        setFamilyCount(1);
        setPoofing(false);
      } else {
        const timeoutId = window.setTimeout(() => {
          timersRef.current.delete("poof");
          setFamilyCount(1);
          setPoofing(false);
        }, 260);
        timersRef.current.set("poof", timeoutId);
      }
    }
  };

  const handleKey = (
    e: KeyboardEvent<SVGGElement>,
    action: (x: number, y: number) => void,
  ) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      const center = getElementCenter(e.currentTarget);
      action(center.x, center.y);
    }
  };

  const onBodyClick = (e: MouseEvent<SVGGElement>) => {
    e.stopPropagation();
    triggerBodyAction(e.clientX, e.clientY);
  };

  const onHatClick = (e: MouseEvent<SVGGElement>) => {
    e.stopPropagation();
    triggerHatAction(e.clientX, e.clientY);
  };

  const onNoseClick = (e: MouseEvent<SVGGElement>) => {
    e.stopPropagation();
    triggerNoseAction(e.clientX, e.clientY);
  };

  const onMoundClick = (e: MouseEvent<SVGGElement>) => {
    e.stopPropagation();
    triggerMoundAction(e.clientX, e.clientY);
  };

  const moundLabel =
    familyCount === 1
      ? "Добавить среднего снеговика на сугроб (сейчас 1 из 3)"
      : familyCount === 2
        ? "Добавить маленького снеговика на сугроб (сейчас 2 из 3)"
        : "Убрать спутников и оставить одного снеговика (сейчас 3 из 3)";

  const rootClassName = joinClasses(
    "winter-snowman",
    isHero ? "winter-snowman-hero" : "winter-snowman-corner",
    `is-outfit-${outfit}`,
    `is-family-${familyCount}`,
    busy && variant === "corner" && "is-busy",
    bouncing && "is-bouncing",
    hatTipping && "is-hat-tipping",
    noseWiggling && "is-nose-wiggling",
    blushing && "is-blushing",
    waving && "is-waving",
    poofing && "is-poofing",
    reducedMotion && "is-reduced",
  );

  return (
    <div
      className={rootClassName}
      data-outfit={outfit}
      data-variant={variant}
      data-family={isHero ? familyCount : undefined}
      draggable={false}
      onMouseDown={(e) => e.preventDefault()}
    >
      <svg
        ref={svgRef}
        className="winter-snowman-svg"
        viewBox={viewBox}
        width={isHero ? 184 : 76}
        height={isHero ? 136 : 107}
        role="group"
        aria-label={
          isHero
            ? `Зимний снеговик (${OUTFIT_LABELS[outfit]})`
            : busy
              ? "Снеговик думает над ответом"
              : `Снеговик-спутник (${OUTFIT_LABELS[outfit]})`
        }
      >
        <defs>
          <radialGradient id={`${gradPrefix}-snow-ball`} cx="36%" cy="28%" r="74%">
            <stop offset="0%" className="winter-snowman-stop-hi" stopColor="#ffffff" />
            <stop offset="56%" className="winter-snowman-stop-mid" stopColor="#ebf2fc" />
            <stop offset="100%" className="winter-snowman-stop-lo" stopColor="#bdcfe8" />
          </radialGradient>

          <linearGradient id={`${gradPrefix}-mound`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" className="winter-snowman-mound-hi" stopColor="#f3f7fd" />
            <stop offset="62%" className="winter-snowman-mound-mid" stopColor="#dde8f6" />
            <stop offset="100%" className="winter-snowman-mound-lo" stopColor="#c1d3eb" />
          </linearGradient>

          <radialGradient id={`${gradPrefix}-shadow`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#263c5e" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#263c5e" stopOpacity="0" />
          </radialGradient>

          <linearGradient id={`${gradPrefix}-carrot`} x1="0" y1="0" x2="1" y2="0.4">
            <stop offset="0%" stopColor="#ff9b42" />
            <stop offset="65%" stopColor="#f06c1f" />
            <stop offset="100%" stopColor="#c4470d" />
          </linearGradient>

          <radialGradient id={`${gradPrefix}-cheek`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#f27a7e" stopOpacity="0.72" />
            <stop offset="100%" stopColor="#f27a7e" stopOpacity="0" />
          </radialGradient>

          <linearGradient id={`${gradPrefix}-beanie`} x1="0" y1="0" x2="0.8" y2="1">
            <stop offset="0%" stopColor="#4f82e8" />
            <stop offset="55%" stopColor="#295cc4" />
            <stop offset="100%" stopColor="#1b3d8a" />
          </linearGradient>

          <linearGradient id={`${gradPrefix}-beanie-cuff`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3c6fd9" />
            <stop offset="100%" stopColor="#204799" />
          </linearGradient>

          <linearGradient id={`${gradPrefix}-tophat`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#343f54" />
            <stop offset="52%" stopColor="#1f2736" />
            <stop offset="100%" stopColor="#131822" />
          </linearGradient>

          <linearGradient id={`${gradPrefix}-cranberry`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#df5d71" />
            <stop offset="100%" stopColor="#942437" />
          </linearGradient>

          <linearGradient id={`${gradPrefix}-explorer`} x1="0" y1="0" x2="0.6" y2="1">
            <stop offset="0%" stopColor="#385380" />
            <stop offset="100%" stopColor="#1a2942" />
          </linearGradient>

          <radialGradient id={`${gradPrefix}-lantern-glow`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffdc8a" stopOpacity="0.82" />
            <stop offset="45%" stopColor="#f6b24c" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#f6b24c" stopOpacity="0" />
          </radialGradient>

          <linearGradient id={`${gradPrefix}-lantern-glass`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fff2bf" />
            <stop offset="100%" stopColor="#f3a63b" />
          </linearGradient>
        </defs>

        {/* Hero frosted snow-mound hotspot */}
        {isHero ? (
          <g
            className="winter-snowman-mound"
            role="button"
            tabIndex={0}
            aria-label={moundLabel}
            onClick={onMoundClick}
            onKeyDown={(e) => handleKey(e, triggerMoundAction)}
          >
            {/* Back snow drift shoulder */}
            <path
              d="M14 123 C28 112 52 110 72 114 C96 118 118 111 142 112 C158 113 168 117 174 123 C162 132 130 135 92 135 C54 135 24 132 14 123 Z"
              className="winter-snowman-mound-shape"
              fill={`url(#${gradPrefix}-mound)`}
              stroke="#8ba4c9"
              strokeWidth="1"
              strokeOpacity="0.65"
            />
            {/* Front sunlit ridge */}
            <path
              d="M24 123 C46 116 74 119 98 118 C126 116 148 118 164 123"
              fill="none"
              className="winter-snowman-mound-crest"
              stroke="#ffffff"
              strokeWidth="1.6"
              strokeLinecap="round"
              opacity="0.78"
            />
            {/* Subtle frost glints hinting interactivity on unoccupied drift spots */}
            {familyCount < 2 ? (
              <path
                className="winter-snowman-mound-spark"
                d="M39 115.5 L40 118 L42.5 119 L40 120 L39 122.5 L38 120 L35.5 119 L38 118 Z"
                fill="#7ba4ea"
                opacity="0.65"
              />
            ) : null}
            {familyCount < 3 ? (
              <path
                className="winter-snowman-mound-spark is-delay"
                d="M146 114.5 L146.9 116.8 L149.2 117.7 L146.9 118.6 L146 120.9 L145.1 118.6 L142.8 117.7 L145.1 116.8 Z"
                fill="#7ba4ea"
                opacity="0.6"
              />
            ) : null}
          </g>
        ) : (
          <ellipse
            cx="92"
            cy="122"
            rx="28"
            ry="5"
            className="winter-snowman-ground-shadow"
            fill={`url(#${gradPrefix}-shadow)`}
          />
        )}

        {/* Buildable hero companions */}
        {isHero && familyCount >= 2 ? (
          <CompanionMedium
            gradPrefix={gradPrefix}
            eyeGroupRef={(node) => {
              leftEyesRef.current = node;
            }}
          />
        ) : null}

        {isHero && familyCount >= 3 ? (
          <CompanionBaby
            gradPrefix={gradPrefix}
            eyeGroupRef={(node) => {
              rightEyesRef.current = node;
            }}
          />
        ) : null}

        {/* Busy thinking orbiting frost stars (corner mode) */}
        {variant === "corner" && busy ? <FrostOrbitStars /> : null}

        {/* Main handcrafted snowman */}
        <g className="winter-snowman-main">
          {/* Contact shadow */}
          <ellipse
            cx="92"
            cy="119.5"
            rx="26"
            ry="5.2"
            className="winter-snowman-ground-shadow"
            fill={`url(#${gradPrefix}-shadow)`}
          />

          {/* Interactive body group (cycles outfit + bounce + wave) */}
          <g
            className="winter-snowman-body"
            role="button"
            tabIndex={0}
            aria-label={`Сменить образ снеговика (сейчас: ${OUTFIT_LABELS[outfit]})`}
            onClick={onBodyClick}
            onKeyDown={(e) => handleKey(e, triggerBodyAction)}
          >
            {/* Left twig arm */}
            <g className="winter-snowman-arm winter-snowman-arm-left">
              <path
                d="M76.5 72.5 L61 62.2"
                fill="none"
                stroke="#6b4d38"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
              <path
                d="M66.2 65.8 L63.5 58.6"
                fill="none"
                stroke="#5b3f2c"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
              <path
                d="M64.2 64.4 L57.5 64.9"
                fill="none"
                stroke="#5b3f2c"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </g>

            {/* Right twig arm (+ micro-lantern when outfit === "lantern") */}
            <g className="winter-snowman-arm winter-snowman-arm-right">
              <path
                d="M107.5 72.5 L124.2 62.2"
                fill="none"
                stroke="#6b4d38"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
              <path
                d="M117.6 66.2 L120.2 58.8"
                fill="none"
                stroke="#5b3f2c"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
              <path
                d="M120 64.8 L127.2 64.2"
                fill="none"
                stroke="#5b3f2c"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              {outfit === "lantern" ? (
                <MicroLantern gradPrefix={gradPrefix} />
              ) : null}
            </g>

            {/* Bottom snowball */}
            <ellipse
              cx="92"
              cy="101.5"
              rx="23"
              ry="19"
              className="winter-snowman-snow winter-snowman-bottom-ball"
              fill={`url(#${gradPrefix}-snow-ball)`}
              stroke="#7f9bc2"
              strokeWidth="1.25"
            />
            <path
              d="M73.8 92.6 A20.5 16.5 0 0 1 94.5 84.8"
              fill="none"
              className="winter-snowman-rim"
              stroke="#ffffff"
              strokeWidth="2"
              strokeLinecap="round"
              opacity="0.72"
            />
            <path
              d="M76 112 Q92 121.2 108 112"
              fill="none"
              className="winter-snowman-belly-shade"
              stroke="#8ba6cc"
              strokeWidth="2.4"
              strokeLinecap="round"
              opacity="0.32"
            />

            {/* Middle torso snowball */}
            <ellipse
              cx="92"
              cy="75"
              rx="17.2"
              ry="14.6"
              className="winter-snowman-snow winter-snowman-torso-ball"
              fill={`url(#${gradPrefix}-snow-ball)`}
              stroke="#7f9bc2"
              strokeWidth="1.2"
            />
            <path
              d="M78.6 68.8 A15.2 12.6 0 0 1 92 62.6"
              fill="none"
              className="winter-snowman-rim"
              stroke="#ffffff"
              strokeWidth="1.7"
              strokeLinecap="round"
              opacity="0.68"
            />

            {/* Interactive coal buttons */}
            <g className="winter-snowman-buttons">
              <circle
                cx="92"
                cy="74"
                r="2.25"
                fill={buttonStyle.fill}
                stroke={buttonStyle.stroke}
                strokeWidth="0.7"
              />
              <circle cx="91.3" cy="73.2" r="0.65" fill={buttonStyle.glint} opacity="0.85" />

              <circle
                cx="92"
                cy="82.4"
                r="2.25"
                fill={buttonStyle.fill}
                stroke={buttonStyle.stroke}
                strokeWidth="0.7"
              />
              <circle cx="91.3" cy="81.6" r="0.65" fill={buttonStyle.glint} opacity="0.85" />

              <circle
                cx="92"
                cy="95.4"
                r="2.35"
                fill={buttonStyle.fill}
                stroke={buttonStyle.stroke}
                strokeWidth="0.7"
              />
              <circle cx="91.2" cy="94.6" r="0.7" fill={buttonStyle.glint} opacity="0.85" />
            </g>

            {/* Knitted striped scarf */}
            <SnowmanScarf outfit={outfit} />
          </g>

          {/* Head + Face + Hat (tilts gently when busy) */}
          <g className="winter-snowman-head-rig">
            {/* Head snowball (also clickable to cycle outfit) */}
            <g
              className="winter-snowman-head-click"
              onClick={onBodyClick}
              aria-hidden="true"
            >
              <ellipse
                cx="92"
                cy="50.2"
                rx="13.8"
                ry="12.6"
                className="winter-snowman-snow winter-snowman-head-ball"
                fill={`url(#${gradPrefix}-snow-ball)`}
                stroke="#7f9bc2"
                strokeWidth="1.2"
              />
              <path
                d="M81 44.4 A12.2 10.6 0 0 1 92.2 39.2"
                fill="none"
                className="winter-snowman-rim"
                stroke="#ffffff"
                strokeWidth="1.6"
                strokeLinecap="round"
                opacity="0.75"
              />
            </g>

            {/* Rosy cheek blush */}
            <ellipse
              className="winter-snowman-cheek"
              cx="83.4"
              cy="53.6"
              rx="3.3"
              ry="1.85"
              fill={`url(#${gradPrefix}-cheek)`}
            />
            <ellipse
              className="winter-snowman-cheek"
              cx="100.6"
              cy="53.6"
              rx="3.3"
              ry="1.85"
              fill={`url(#${gradPrefix}-cheek)`}
            />

            {/* Expressive cursor-tracking charcoal pebble eyes */}
            <g className="winter-snowman-eyes" ref={mainEyesRef}>
              <ellipse cx="86.8" cy="48.6" rx="1.95" ry="2.15" fill="#171e2c" />
              <ellipse cx="97.2" cy="48.5" rx="1.9" ry="2.1" fill="#171e2c" />
              <circle cx="87.4" cy="47.8" r="0.68" fill="#f5f8ff" />
              <circle cx="97.8" cy="47.7" r="0.68" fill="#f5f8ff" />
            </g>

            {/* Dotted pebble smile */}
            <g className="winter-snowman-smile" fill="#232c3d">
              <circle cx="86.6" cy="56.1" r="0.95" />
              <circle cx="89.1" cy="57.7" r="1" />
              <circle cx="92" cy="58.2" r="1.05" />
              <circle cx="94.9" cy="57.7" r="1" />
              <circle cx="97.4" cy="56.1" r="0.95" />
            </g>

            {/* Dedicated clickable carrot nose */}
            <g
              className="winter-snowman-nose"
              role="button"
              tabIndex={0}
              aria-label="Пошевелить морковку-нос"
              onClick={onNoseClick}
              onKeyDown={(e) => handleKey(e, triggerNoseAction)}
            >
              {/* Soft nose shadow on cheek */}
              <path
                d="M92.2 52.8 L104.2 55.2 L91.8 54.4 Z"
                fill="#567199"
                opacity="0.18"
              />
              {/* Sculpted carrot cone */}
              <path
                d="M91.4 50.1 C89.6 50.2 89.4 53.7 91.5 54 L106.2 53.5 Q107.2 52.7 106.2 52 Z"
                fill={`url(#${gradPrefix}-carrot)`}
                stroke="#9e3d0a"
                strokeWidth="0.8"
                strokeLinejoin="round"
              />
              {/* Carrot ridges */}
              <path
                d="M94.8 50.6 L94.8 53.4 M98.6 51.1 L98.5 53.3 M102.2 51.6 L102.1 53.1"
                stroke="#b0440c"
                strokeWidth="0.7"
                strokeLinecap="round"
                opacity="0.55"
              />
              {/* Crisp top specular highlight */}
              <path
                d="M92.2 51 L101.6 51.9"
                stroke="#ffd39c"
                strokeWidth="0.85"
                strokeLinecap="round"
                opacity="0.85"
              />
              {/* Generous invisible hit pad for easy click/tap */}
              <rect x="88" y="48.5" width="21" height="8" fill="transparent" />
            </g>

            {/* Dedicated clickable hat/headgear */}
            <g
              className="winter-snowman-hat"
              role="button"
              tabIndex={0}
              aria-label={`Подбросить шапку (${OUTFIT_LABELS[outfit]})`}
              onClick={onHatClick}
              onKeyDown={(e) => handleKey(e, triggerHatAction)}
            >
              <SnowmanHeadgear outfit={outfit} gradPrefix={gradPrefix} />
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}
