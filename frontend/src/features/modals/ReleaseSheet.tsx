/** «Что нового» — opened from the profile menu in the sidebar. */

import type { CSSProperties } from "react";
import { Button } from "../../shared/ui/Button";
import { DialogShell } from "../../shared/ui/DialogShell";
import { RELEASE_VERSION, releaseNotes } from "./releaseNotes";

type Props = {
  open: boolean;
  onClose: () => void;
};

export function ReleaseSheet({ open, onClose }: Props) {
  return (
    <DialogShell
      open={open}
      onClose={onClose}
      eyebrow="Agent Chat"
      title="Что нового"
      size="md"
      bodyClassName="release-body"
      footer={
        <Button variant="secondary" className="ui-btn-full" onClick={onClose}>
          Закрыть
        </Button>
      }
    >
      <ol className="release-log">
        {releaseNotes.map((note, index) => {
          const current = note.version === RELEASE_VERSION;
          return (
            <li
              key={note.version}
              className={current ? "release-stop is-current" : "release-stop"}
              style={{ "--stop-delay": `${Math.min(index, 5) * 60}ms` } as CSSProperties}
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
    </DialogShell>
  );
}
