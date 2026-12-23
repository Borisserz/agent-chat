/** Reusable copy-to-clipboard button with instant visual confirmation. */

import { useEffect, useRef, useState } from "react";
import { IconCheck, IconCopy } from "./icons";

type Props = {
  text: string;
  label?: string;
  copiedLabel?: string;
  compact?: boolean;
  revealLabel?: boolean;
  className?: string;
  title?: string;
  onCopied?: () => void;
};

async function writeClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea fallback.
    }
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function CopyButton({
  text,
  label = "Копировать",
  copiedLabel = "Скопировано",
  compact = false,
  revealLabel = false,
  className = "",
  title,
  onCopied,
}: Props) {
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    const ok = await writeClipboard(text);
    setStatus(ok ? "copied" : "error");
    if (ok) onCopied?.();
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setStatus("idle");
      timerRef.current = null;
    }, 1600);
  }

  const copied = status === "copied";
  const failed = status === "error";
  const useReveal = revealLabel && !compact;
  const errorLabel = "Ошибка копирования";
  const accessibleLabel = copied
    ? copiedLabel
    : failed
      ? errorLabel
      : title || label;

  const labelContent = (
    <span className={`copy-btn-label${useReveal ? " btn-reveal-inner" : ""}`}>
      <span className={status !== "idle" ? "is-hidden" : undefined}>{label}</span>
      <span className={!copied ? "is-hidden" : undefined}>{copiedLabel}</span>
      {failed ? <span>Ошибка</span> : null}
    </span>
  );

  return (
    <button
      type="button"
      className={`copy-btn${compact ? " is-compact" : ""}${useReveal ? " is-reveal" : ""}${copied ? " is-copied" : ""}${failed ? " is-error" : ""}${className ? ` ${className}` : ""}`}
      title={useReveal ? undefined : accessibleLabel}
      aria-label={accessibleLabel}
      onClick={() => void handleCopy()}
    >
      <span className="copy-icon-slot" aria-hidden="true">
        <IconCopy size={14} className="ico-copy" />
        <IconCheck size={14} className="ico-check" />
      </span>
      {!compact ? (
        useReveal ? (
          <span className="btn-reveal-track">{labelContent}</span>
        ) : (
          labelContent
        )
      ) : null}
    </button>
  );
}
