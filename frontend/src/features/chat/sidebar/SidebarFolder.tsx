/** Collapsible sidebar folder group with inline rename and delete confirmation. */

import { useState } from "react";
import { useInlineRename } from "../../../shared/hooks/useInlineRename";
import { useConfirm } from "../../../shared/ui/ConfirmModal";
import { IconChevron, IconFolder } from "../../../shared/ui/icons";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { SidebarRowList, type ChatRowHandlers } from "./SidebarRowList";

type Props = {
  title: string;
  items: HistoryItem[];
  folders: HistoryFolder[];
  activeChatId?: string | null;
  handlers: ChatRowHandlers;
  defaultOpen?: boolean;
  onRename: (name: string) => void;
  onDelete: () => void;
  generatingChatIds: string[];
  titleMaxLength: number;
  nameMaxLength: number;
};

export function SidebarFolder({
  title,
  items,
  folders,
  activeChatId = null,
  handlers,
  defaultOpen = false,
  onRename,
  onDelete,
  generatingChatIds,
  titleMaxLength,
  nameMaxLength,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const rename = useInlineRename(title, onRename);
  const confirm = useConfirm();

  return (
    <section className={`hist-group${open ? " is-open" : ""}`}>
      <div className="hist-group-head">
        <button
          type="button"
          className="hist-group-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className={`hist-chev${open ? " is-open" : ""}`}>
            <IconChevron size={12} />
          </span>
          <span className="hist-group-ico" aria-hidden>
            <IconFolder size={13} />
          </span>
          {rename.renaming ? (
            <input
              className="hist-rename"
              value={rename.draft}
              autoFocus
              maxLength={nameMaxLength}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => rename.setDraft(e.target.value)}
              onBlur={rename.commitRename}
              onKeyDown={rename.handleKeyDown}
            />
          ) : (
            <span className="hist-group-title">{title}</span>
          )}
          <span className="hist-group-count">{items.length}</span>
        </button>
        <div className="hist-group-tools">
          <button
            type="button"
            className="hist-act"
            title="Переименовать"
            aria-label="Переименовать папку"
            onClick={rename.startRename}
          >
            <span className="hist-act-glyph" aria-hidden>
              Aa
            </span>
          </button>
          <button
            type="button"
            className="hist-act hist-act-danger"
            title="Удалить папку"
            aria-label="Удалить папку"
            onClick={async () => {
              const ok = await confirm({
                title: "Удалить папку?",
                eyebrow: "папка · удаление",
                message: `Удалить папку «${title}»? Все чаты сохранятся в истории.`,
                confirmLabel: "Удалить папку",
                danger: true,
              });
              if (ok) {
                onDelete();
              }
            }}
          >
            ×
          </button>
        </div>
      </div>
      {open ? (
        <SidebarRowList
          items={items}
          folders={folders}
          activeChatId={activeChatId}
          handlers={handlers}
          generatingChatIds={generatingChatIds}
          titleMaxLength={titleMaxLength}
          className="hist-list"
          emptyLabel="Пусто"
        />
      ) : null}
    </section>
  );
}
