/** Agent Chat stroke icons — optically scaled stroke weight. */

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

function strokeProps({ size = 18 }: IconProps) {
  return {
    stroke: "currentColor",
    strokeWidth: size <= 13 ? 1.9 : 1.65,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
}

export function IconPlus(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconSend(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  );
}

export function IconStop(p: IconProps) {
  return (
    <svg {...base(p)}>
      <rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconSettings(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <circle cx="12" cy="12" r="3" {...s} />
      <path
        {...s}
        d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
      />
    </svg>
  );
}

export function IconPin(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 17v5" />
      <path
        {...s}
        d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
      />
    </svg>
  );
}

export function IconFolder(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path
        {...s}
        d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l1.8 1.8H19.5A1.5 1.5 0 0 1 21 9.3v8.2a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-10z"
      />
    </svg>
  );
}

export function IconChevron(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M9 6l6 6-6 6" />
    </svg>
  );
}

export function IconPanelLeft(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <rect x="3" y="4" width="18" height="16" rx="2" {...s} />
      <path {...s} d="M9 4v16" />
    </svg>
  );
}

export function IconCopy(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <rect x="9" y="9" width="11" height="11" rx="1.5" {...s} />
      <path {...s} d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
}

export function IconCheck(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

export function IconHelp(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <circle {...s} cx="12" cy="12" r="9" />
      <path {...s} d="M9.4 9.2a2.6 2.6 0 1 1 3.55 2.42c-.62.26-.95.82-.95 1.48v.35" />
      <circle cx="12" cy="17.1" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconUsers(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <circle {...s} cx="9" cy="8" r="3" />
      <path {...s} d="M3.5 18.5c.6-2.6 2.7-4 5.5-4s4.9 1.4 5.5 4" />
      <circle {...s} cx="16.5" cy="8.5" r="2.4" />
      <path {...s} d="M15.2 14.6c2.2.3 3.8 1.6 4.3 3.9" />
    </svg>
  );
}

export function IconLogOut(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path {...s} d="M16 17l5-5-5-5" />
      <path {...s} d="M21 12H9" />
    </svg>
  );
}

export function IconEye(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z" />
      <circle {...s} cx="12" cy="12" r="2.75" />
    </svg>
  );
}

export function IconEyeOff(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M3 3l18 18" />
      <path {...s} d="M10.6 5.7A11.4 11.4 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a18.2 18.2 0 0 1-3.2 4.1" />
      <path {...s} d="M6.6 6.6C4 8.3 2 12 2 12s3.5 6.5 10 6.5c1.7 0 3.2-.4 4.5-1" />
    </svg>
  );
}

export function IconX(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M18 6L6 18M6 6l12 12" />
    </svg>
  );
}

export function IconMoreHorizontal(p: IconProps) {
  return (
    <svg {...base(p)}>
      <circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconEdit(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 20h9" />
      <path {...s} d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

export function IconTrash(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14" />
    </svg>
  );
}

export function IconArrowDown(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 5v14M6 13l6 6 6-6" />
    </svg>
  );
}

export function IconSearch(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <circle {...s} cx="11" cy="11" r="7" />
      <path {...s} d="M20 20l-3.6-3.6" />
    </svg>
  );
}

export function IconShield(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 3l7.5 3v5.5c0 4.6-3.1 8.4-7.5 9.5-4.4-1.1-7.5-4.9-7.5-9.5V6L12 3z" />
    </svg>
  );
}

export function IconRefresh(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M20 11a8 8 0 1 0-2.34 5.66L20 14" />
      <path {...s} d="M20 4v7h-7" />
    </svg>
  );
}

export function IconRotateCcw(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path {...s} d="M3 3v5h5" />
    </svg>
  );
}

export function IconWrapText(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4" />
      <path {...s} d="M16 16l-2 2 2 2M3 18h7" />
    </svg>
  );
}

export function IconBarChart(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M4 20h16" />
      <path {...s} d="M8 20V12M12 20V6M16 20v-9" />
    </svg>
  );
}

export function IconCpu(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <rect {...s} x="6" y="6" width="12" height="12" rx="2" />
      <rect {...s} x="9.5" y="9.5" width="5" height="5" rx="0.5" />
      <path {...s} d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
    </svg>
  );
}

export function IconSliders(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle {...s} cx="16" cy="7" r="2" />
      <circle {...s} cx="10" cy="17" r="2" />
    </svg>
  );
}

export function IconPalette(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path
        {...s}
        d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.4-.7-.4-1.1 0-.9.8-1.7 1.7-1.7H17a4 4 0 0 0 4-4c0-4.6-4-8.3-9-8.3Z"
      />
      <circle cx="8" cy="11" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="11.5" cy="7.5" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="16" cy="9.5" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconSnowflake(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25l-16.4 9.5" />
      <path
        {...s}
        d="M9.6 5.2L12 7l2.4-1.8M9.6 18.8L12 17l2.4 1.8M16.7 6.5l-.4 3 2.8 1.2M7.3 17.5l.4-3-2.8-1.2M19.1 13.3l-2.8 1.2.4 3M4.9 10.7l2.8-1.2-.4-3"
      />
    </svg>
  );
}

export function IconActivity(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M22 12h-4l-3 8-6-16-3 8H2" />
    </svg>
  );
}

export function IconAlertCircle(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <circle {...s} cx="12" cy="12" r="9" />
      <path {...s} d="M12 8v5" />
      <circle cx="12" cy="16.5" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconPaperclip(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path
        {...s}
        d="M21.44 11.05l-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.49-8.49a3.67 3.67 0 1 1 5.19 5.19l-8.49 8.49a1.83 1.83 0 0 1-2.59-2.59l7.78-7.78"
      />
    </svg>
  );
}

export function IconFileText(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path
        {...s}
        d="M14 2H6.5A1.5 1.5 0 0 0 5 3.5v17A1.5 1.5 0 0 0 6.5 22h11a1.5 1.5 0 0 0 1.5-1.5V7l-5-5Z"
      />
      <path {...s} d="M14 2v5h5M8.5 12.5h7M8.5 16h7M8.5 9h2.5" />
    </svg>
  );
}

export function IconDownload(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path {...s} d="M12 3v12M7.5 10.5L12 15l4.5-4.5M4 19h16" />
    </svg>
  );
}

export function IconAlertTriangle(p: IconProps) {
  const s = strokeProps(p);
  return (
    <svg {...base(p)}>
      <path
        {...s}
        d="M10.3 4.2 2.4 18a1.9 1.9 0 0 0 1.7 2.8h15.8a1.9 1.9 0 0 0 1.7-2.8L13.7 4.2a1.9 1.9 0 0 0-3.4 0Z"
      />
      <path {...s} d="M12 9.5v4.2" />
      <circle cx="12" cy="16.9" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconBrandMark({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className={className ? `brand-mark ${className}` : "brand-mark"}
    >
      <rect width="28" height="28" rx="8" fill="currentColor" />
      <path
        d="M14 6.5c.35 3.45 2.05 5.15 5.5 5.5-3.45.35-5.15 2.05-5.5 5.5-.35-3.45-2.05-5.15-5.5-5.5 3.45-.35 5.15-2.05 5.5-5.5Z"
        fill="var(--on-primary, #ffffff)"
      />
    </svg>
  );
}
