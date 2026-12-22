/** Agent Chat stroke icons — 1.65 weight. */

type IconProps = {
  size?: number;
  className?: string;
};

function base({ size = 18, className }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none" as const,
    className,
    "aria-hidden": true as const,
  };
}

const stroke = {
  stroke: "currentColor",
  strokeWidth: 1.65,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function IconPlus(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path {...stroke} d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconSend(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path {...stroke} d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  );
}

export function IconStop(p: IconProps) {
  return (
    <svg {...base(p)}>
      <rect
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="4"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

export function IconSettings(p: IconProps) {
  return (
    <svg {...base(p)}>
      <circle cx="12" cy="12" r="3" {...stroke} />
      <path
        {...stroke}
        d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
      />
    </svg>
  );
}

export function IconPin(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path
        {...stroke}
        d="M12 17v5M9.2 10.2l-2.4 1.1 4.1 4.1 1.1-2.4M15.5 4.5l4 4-6.2 2.6L9.9 7.7 15.5 4.5z"
      />
    </svg>
  );
}

export function IconFolder(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path
        {...stroke}
        d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l1.8 1.8H19.5A1.5 1.5 0 0 1 21 9.3v8.2a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-10z"
      />
    </svg>
  );
}

export function IconChevron(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path {...stroke} d="M9 6l6 6-6 6" />
    </svg>
  );
}

export function IconPanelLeft(p: IconProps) {
  return (
    <svg {...base(p)}>
      <rect x="3" y="4" width="18" height="16" rx="2" {...stroke} />
      <path {...stroke} d="M9 4v16" />
    </svg>
  );
}

export function IconCopy(p: IconProps) {
  return (
    <svg {...base(p)}>
      <rect x="9" y="9" width="11" height="11" rx="1.5" {...stroke} />
      <path {...stroke} d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
}

export function IconCheck(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path {...stroke} d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

export function IconHelp(p: IconProps) {
  return (
    <svg {...base(p)}>
      <circle {...stroke} cx="12" cy="12" r="8.25" />
      <path {...stroke} d="M9.6 9.3a2.4 2.4 0 1 1 3.3 2.2c-.7.4-1.1.9-1.1 1.7" />
      <path {...stroke} d="M12 17.2h.01" />
    </svg>
  );
}

export function IconUsers(p: IconProps) {
  return (
    <svg {...base(p)}>
      <circle {...stroke} cx="9" cy="8" r="3" />
      <path {...stroke} d="M3.5 18.5c.6-2.6 2.7-4 5.5-4s4.9 1.4 5.5 4" />
      <circle {...stroke} cx="16.5" cy="8.5" r="2.4" />
      <path {...stroke} d="M15.2 14.6c2.2.3 3.8 1.6 4.3 3.9" />
    </svg>
  );
}

export function IconLogOut(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path {...stroke} d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path {...stroke} d="M16 17l5-5-5-5" />
      <path {...stroke} d="M21 12H9" />
    </svg>
  );
}

export function IconEye(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path {...stroke} d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z" />
      <circle {...stroke} cx="12" cy="12" r="2.75" />
    </svg>
  );
}

export function IconEyeOff(p: IconProps) {
  return (
    <svg {...base(p)}>
      <path {...stroke} d="M3 3l18 18" />
      <path {...stroke} d="M10.6 5.7A11.4 11.4 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a18.2 18.2 0 0 1-3.2 4.1" />
      <path {...stroke} d="M6.6 6.6C4 8.3 2 12 2 12s3.5 6.5 10 6.5c1.7 0 3.2-.4 4.5-1" />
    </svg>
  );
}

export function IconBrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="brand-mark"
    >
      <rect width="28" height="28" rx="8" fill="currentColor" />
      <path
        d="M14 6.5c.35 3.45 2.05 5.15 5.5 5.5-3.45.35-5.15 2.05-5.5 5.5-.35-3.45-2.05-5.15-5.5-5.5 3.45-.35 5.15-2.05 5.5-5.5Z"
        fill="var(--on-primary, #ffffff)"
      />
    </svg>
  );
}
