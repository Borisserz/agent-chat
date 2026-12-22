/** «Что нового» — opened from the version line in the sidebar. */

import { ModalDialog } from "../../shared/ui/ModalDialog";
import { RELEASE_VERSION, releaseNotes } from "./releaseNotes";

type Props = {
  open: boolean;
  onClose: () => void;
};

export function ReleaseSheet({ open, onClose }: Props) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      className="settings-modal release-modal"
    >
      {({ titleId }) => (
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
      )}
    </ModalDialog>
  );
}
