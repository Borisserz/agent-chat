/** «Что нового» — opened from the version line in the sidebar. */

import { useEffect, useId, useRef } from "react";
import { RELEASE_VERSION, releaseNotes } from "../domain/releaseNotes";
import { useFocusTrap } from "./useFocusTrap";

type Props = {
  open: boolean;
  onClose: () => void;
};

export function ReleaseSheet({ open, onClose }: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, { active: open });

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onClose();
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

  return (
    <div
      ref={dialogRef}
      className="settings-modal release-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="settings-modal-sheet release-sheet">
        <header className="settings-modal-head">
          <div>
            <p className="settings-modal-eyebrow">Agent Chat</p>
            <h2 id={titleId} className="settings-modal-title">
              Что нового
            </h2>
          </div>
          <button
            type="button"
            className="settings-modal-x"
            onClick={onClose}
            aria-label="Закрыть"
          >
            ×
          </button>
        </header>
        <div className="settings-modal-body release-body">
          <ol className="release-log">
            {releaseNotes.map((note, index) => {
              const current = note.version === RELEASE_VERSION;
              return (
                <li
                  key={note.version}
                  className={current ? "release-stop is-current" : "release-stop"}
                  style={{ animationDelay: `${70 + index * 110}ms` }}
                >
                  <div className="release-stop-card">
                    <div className="release-stop-head">
                      <span className="release-stop-ver">{note.version}</span>
                      <time className="release-stop-date">{note.date}</time>
                      {current ? (
                        <span className="release-current">текущая</span>
                      ) : null}
                    </div>
                    {note.groups.map((group) => (
                      <section key={group.title} className="release-group">
                        <h3 className="release-group-title">{group.title}</h3>
                        <ul>
                          {group.items.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </div>
  );
}
