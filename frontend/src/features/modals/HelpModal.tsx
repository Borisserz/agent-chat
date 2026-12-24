/** Agent Chat user guide — table of contents, updated sections, and keyboard shortcuts. */

import { Fragment, useRef } from "react";
import { Button } from "../../shared/ui/Button";
import { DialogShell } from "../../shared/ui/DialogShell";
import { Kbd } from "./Kbd";
import {
  HELP_GUIDE_EYEBROW,
  HELP_GUIDE_SECTIONS,
  HELP_GUIDE_TITLE,
  HELP_SHORTCUTS,
} from "./helpGuide";

type Props = {
  open: boolean;
  onClose: () => void;
};

export function HelpModal({ open, onClose }: Props) {
  const bodyRef = useRef<HTMLDivElement>(null);

  const jumpTo = (id: string) => {
    const target = bodyRef.current?.querySelector(`#help-sec-${id}`);
    const behavior =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth";
    target?.scrollIntoView({ behavior, block: "start" });
  };

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      onOpen={() => bodyRef.current?.scrollTo({ top: 0 })}
      eyebrow={HELP_GUIDE_EYEBROW}
      title={HELP_GUIDE_TITLE}
      size="lg"
      bodyRef={bodyRef}
      footer={
        <Button variant="primary" className="ui-btn-full" onClick={onClose}>
          Понятно
        </Button>
      }
    >
      <nav className="help-toc" aria-label="Разделы справки">
        {HELP_GUIDE_SECTIONS.map((sec) => (
          <button
            key={sec.id}
            type="button"
            className="help-toc-btn"
            onClick={() => jumpTo(sec.id)}
          >
            {sec.title}
          </button>
        ))}
        <button
          type="button"
          className="help-toc-btn"
          onClick={() => jumpTo("shortcuts")}
        >
          Клавиши
        </button>
      </nav>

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
          {sec.paragraphs?.map((p, idx) => (
            <p key={`${sec.id}-p-${idx}`} className="help-block-p">
              {p}
            </p>
          ))}
          {sec.bullets?.length ? (
            <ul className="help-block-list">
              {sec.bullets.map((item, idx) => (
                <li key={`${sec.id}-b-${idx}`}>{item}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}

      <section
        id="help-sec-shortcuts"
        className="help-block"
        aria-labelledby="help-h-shortcuts"
      >
        <h3 className="help-block-title" id="help-h-shortcuts">
          Горячие клавиши
        </h3>
        <ul className="help-shortcuts-list">
          {HELP_SHORTCUTS.map((sc) => (
            <li key={sc.label} className="help-shortcut-row">
              <span className="help-shortcut-label">{sc.label}</span>
              <span className="help-shortcut-keys">
                {sc.keys.map((key, idx) => (
                  <Fragment key={key}>
                    {idx > 0 ? <span className="help-shortcut-plus">+</span> : null}
                    <Kbd>{key}</Kbd>
                  </Fragment>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </DialogShell>
  );
}
