/** Agent Chat user guide — how to use the desk. */

import { useRef } from "react";
import { Button } from "../../shared/ui/Button";
import { DialogShell } from "../../shared/ui/DialogShell";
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
    </DialogShell>
  );
}
