/** Agent Chat user guide — table of contents, updated sections, and keyboard shortcuts. */

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { DialogShell } from "../../shared/ui/DialogShell";
import { IconSearch, IconX } from "../../shared/ui/icons";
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
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string>(HELP_GUIDE_SECTIONS[0]?.id ?? "shortcuts");

  const needle = query.trim().toLowerCase();

  const filteredSections = useMemo(() => {
    if (!needle) return HELP_GUIDE_SECTIONS;
    return HELP_GUIDE_SECTIONS.flatMap((sec) => {
      if (sec.title.toLowerCase().includes(needle)) return [sec];
      const paragraphs = sec.paragraphs?.filter((p) => p.toLowerCase().includes(needle));
      const bullets = sec.bullets?.filter((b) => b.toLowerCase().includes(needle));
      if ((paragraphs?.length ?? 0) === 0 && (bullets?.length ?? 0) === 0) {
        return [];
      }
      return [{ ...sec, paragraphs, bullets }];
    });
  }, [needle]);

  const filteredShortcuts = useMemo(() => {
    if (!needle) return HELP_SHORTCUTS;
    return HELP_SHORTCUTS.filter(
      (sc) =>
        sc.label.toLowerCase().includes(needle) ||
        sc.keys.join(" + ").toLowerCase().includes(needle),
    );
  }, [needle]);

  const tocIds = useMemo(() => {
    const ids = filteredSections.map((sec) => sec.id);
    if (filteredShortcuts.length > 0) ids.push("shortcuts");
    return ids;
  }, [filteredSections, filteredShortcuts]);

  const hasMatches = tocIds.length > 0;

  useEffect(() => {
    if (!open) return;
    if (tocIds.length > 0 && !tocIds.includes(activeId)) {
      setActiveId(tocIds[0]);
    }
  }, [open, tocIds, activeId]);

  useEffect(() => {
    if (!open) return;
    const root = bodyRef.current;
    if (!root || tocIds.length === 0) return;

    const sectionEls = tocIds
      .map((id) => root.querySelector<HTMLElement>(`#help-sec-${id}`))
      .filter((el): el is HTMLElement => el !== null);
    if (sectionEls.length === 0) return;

    const ratios = new Map<string, number>();

    const updateActive = () => {
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 8) {
        setActiveId(tocIds[tocIds.length - 1]);
        return;
      }
      let bestId = "";
      let bestRatio = -1;
      for (const id of tocIds) {
        const ratio = ratios.get(id) ?? 0;
        if (ratio > bestRatio && ratio > 0) {
          bestRatio = ratio;
          bestId = id;
        }
      }
      if (bestId) {
        setActiveId(bestId);
      }
    };

    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const id = entry.target.id.replace(/^help-sec-/, "");
                ratios.set(id, entry.isIntersecting ? entry.intersectionRatio : 0);
              }
              updateActive();
            },
            {
              root,
              rootMargin: "-96px 0px -48% 0px",
              threshold: [0, 0.15, 0.4, 0.75, 1],
            },
          )
        : null;

    if (observer) {
      for (const el of sectionEls) observer.observe(el);
    }

    const onScroll = () => {
      if (root.scrollTop <= 8) {
        setActiveId(tocIds[0]);
      } else if (root.scrollTop + root.clientHeight >= root.scrollHeight - 8) {
        setActiveId(tocIds[tocIds.length - 1]);
      }
    };
    root.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      observer?.disconnect();
      root.removeEventListener("scroll", onScroll);
    };
  }, [open, tocIds]);

  const jumpTo = (id: string) => {
    setActiveId(id);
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
      onOpen={() => {
        setQuery("");
        setActiveId(HELP_GUIDE_SECTIONS[0]?.id ?? "shortcuts");
        bodyRef.current?.scrollTo({ top: 0 });
      }}
      eyebrow={HELP_GUIDE_EYEBROW}
      title={HELP_GUIDE_TITLE}
      size="lg"
      bodyRef={bodyRef}
      bodyClassName="help-body"
      footer={
        <Button variant="primary" className="ui-btn-full" onClick={onClose}>
          Понятно
        </Button>
      }
    >
      <div className="help-sticky-nav">
        <div className="help-filter-wrap">
          <IconSearch size={14} className="help-filter-ico" />
          <input
            type="search"
            className="help-filter-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
            }}
            placeholder="Фильтр по справке и клавишам…"
            aria-label="Фильтр по справке и клавишам"
          />
          {query ? (
            <button
              type="button"
              className="help-filter-clear"
              onClick={() => setQuery("")}
              aria-label="Очистить фильтр"
            >
              <IconX size={13} />
            </button>
          ) : null}
        </div>

        {hasMatches ? (
          <nav className="help-toc" aria-label="Разделы справки">
            {filteredSections.map((sec) => {
              const isActive = activeId === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  className={isActive ? "help-toc-btn is-active" : "help-toc-btn"}
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => jumpTo(sec.id)}
                >
                  {sec.title}
                </button>
              );
            })}
            {filteredShortcuts.length > 0 ? (
              <button
                type="button"
                className={activeId === "shortcuts" ? "help-toc-btn is-active" : "help-toc-btn"}
                aria-current={activeId === "shortcuts" ? "true" : undefined}
                onClick={() => jumpTo("shortcuts")}
              >
                Клавиши
              </button>
            ) : null}
          </nav>
        ) : null}
      </div>

      {!hasMatches ? (
        <div className="help-empty" role="status">
          <p>Ничего не найдено по запросу «{query.trim()}»</p>
          <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
            Сбросить фильтр
          </Button>
        </div>
      ) : (
        <>
          {filteredSections.map((sec) => (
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

          {filteredShortcuts.length > 0 ? (
            <section
              id="help-sec-shortcuts"
              className="help-block"
              aria-labelledby="help-h-shortcuts"
            >
              <h3 className="help-block-title" id="help-h-shortcuts">
                Горячие клавиши
              </h3>
              <ul className="help-shortcuts-list">
                {filteredShortcuts.map((sc) => (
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
          ) : null}
        </>
      )}
    </DialogShell>
  );
}
