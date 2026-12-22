/** Agent Chat user guide — how to use the desk. */

import { useRef } from "react";
import { ModalDialog } from "../../shared/ui/ModalDialog";
import {
  HELP_GUIDE_EYEBROW,
  HELP_GUIDE_SECTIONS,
  HELP_GUIDE_TITLE,
} from "./helpGuide";

type Props = {
  open: boolean;
  onClose: () => void;
};

export function HelpModal({ open, onClose }: Props) {
  const bodyRef = useRef<HTMLDivElement>(null);

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      onOpen={() => bodyRef.current?.scrollTo({ top: 0 })}
      className="help-modal"
    >
      {({ titleId }) => (
        <div className="help-modal-sheet">
          <header className="help-modal-head">
            <div>
              <p className="help-modal-eyebrow">{HELP_GUIDE_EYEBROW}</p>
              <h2 id={titleId} className="help-modal-title">
                {HELP_GUIDE_TITLE}
              </h2>
            </div>
            <button
              type="button"
              className="help-modal-x"
              onClick={onClose}
              aria-label="Закрыть"
            >
              ×
            </button>
          </header>

          <div ref={bodyRef} className="help-modal-body">
            {HELP_GUIDE_SECTIONS.map((sec) => (
              <section
                key={sec.id}
                id={`help-sec-${sec.id}`}
                className="help-block"
                aria-labelledby={`help-h-${sec.id}`}
              >
                <h3 className="help-block-title" id={`help-h-${sec.id}`}>
                  {sec.title}
                </h3>
                {sec.paragraphs?.map((p) => (
                  <p key={p.slice(0, 48)} className="help-block-p">
                    {p}
                  </p>
                ))}
                {sec.bullets?.length ? (
                  <ul className="help-block-list">
                    {sec.bullets.map((item) => (
                      <li key={item.slice(0, 64)}>{item}</li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ))}
          </div>

          <footer className="help-modal-foot">
            <button
              type="button"
              className="help-modal-done"
              onClick={onClose}
            >
              Понятно
            </button>
          </footer>
        </div>
      )}
    </ModalDialog>
  );
}
