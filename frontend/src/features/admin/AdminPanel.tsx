/** Modular Admin Panel shell: left rail navigation + row-based sections. */

import { useEffect, useId, useRef, useState } from "react";
import { useFocusTrap } from "../../shared/useFocusTrap";
import { ArchiveSection } from "./ArchiveSection";
import { ConnectionSection } from "./ConnectionSection";
import { GeneralSection } from "./GeneralSection";
import { ThemeSection } from "./ThemeSection";
import { UsageSection } from "./UsageSection";

type Props = {
  open: boolean;
  onClose: () => void;
};

type Section = "archive" | "usage" | "connection" | "general" | "theme";

const SECTIONS: Array<{ id: Section; label: string; hint: string }> = [
  { id: "archive", label: "Пользователи и чаты", hint: "Активные и архивные переписки" },
  { id: "usage", label: "Использование", hint: "Токены по пользователям и архиву" },
  { id: "connection", label: "Модель и API", hint: "OpenAI-совместимый провайдер" },
  { id: "general", label: "Общие", hint: "Регистрация и хранение архива" },
  { id: "theme", label: "Тема", hint: "Светлая, тёмная или системная" },
];

export function AdminPanel({ open, onClose }: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<Section>("archive");
  const [error, setError] = useState<string | null>(null);

  useFocusTrap(dialogRef, { active: open });

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  const activeMeta = SECTIONS.find((item) => item.id === section);

  return (
    <div
      ref={dialogRef}
      className="admin-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="admin-panel-sheet">
        <aside className="admin-nav">
          <div className="admin-nav-brand">
            <h2 id={titleId} className="admin-panel-title">
              Админка
            </h2>
            <p className="admin-panel-sub">Управление системой</p>
          </div>
          <nav className="admin-nav-list" aria-label="Разделы админки">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={section === item.id ? "page" : undefined}
                className={`admin-nav-item${section === item.id ? " is-active" : ""}`}
                onClick={() => {
                  setSection(item.id);
                  setError(null);
                }}
              >
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>

        <div className="admin-main">
          <header className="admin-panel-head">
            <div className="admin-panel-head-copy">
              <h3 className="admin-main-title">{activeMeta?.label}</h3>
              <p className="admin-main-hint">{activeMeta?.hint}</p>
            </div>
            <button
              type="button"
              className="admin-panel-x"
              onClick={onClose}
              aria-label="Закрыть"
            >
              ×
            </button>
          </header>

          {error ? (
            <p className="admin-panel-error" role="alert">
              {error}
            </p>
          ) : null}

          {section === "archive" ? <ArchiveSection onError={setError} /> : null}
          {section === "usage" ? <UsageSection onError={setError} /> : null}
          {section === "connection" ? <ConnectionSection onError={setError} /> : null}
          {section === "general" ? <GeneralSection onError={setError} /> : null}
          {section === "theme" ? <ThemeSection /> : null}
        </div>
      </div>
    </div>
  );
}
