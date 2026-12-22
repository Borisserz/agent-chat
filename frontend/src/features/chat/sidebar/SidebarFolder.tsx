/** Collapsible sidebar folder group with inline rename and delete confirmation. */

import { useState } from "react";
import type { HistoryFolder, HistoryItem } from "../../../domain/chatHistory";
import { useConfirm } from "../../../shared/ConfirmModal";
import { IconChevron, IconFolder } from "../../../shared/icons";
import { SidebarRow } from "./SidebarRow";

type Props = {
  title: string;
  items: HistoryItem[];
  folders: HistoryFolder[];
  defaultOpen?: boolean;
  onOpenHistory: (item: HistoryItem) => void;
  onTogglePin: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onMoveToFolder: (chatId: string, folderId: string | null) => void;
  onDeleteChat: (chatId: string) => void;
  onStopChat?: (chatId: string) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  busy: boolean;
  generatingChatIds: string[];
  titleMaxLength: number;
  nameMaxLength: number;
};

export function SidebarFolder({
  title,
  items,
  folders,
  defaultOpen = false,
  onOpenHistory,
  onTogglePin,
  onRenameChat,
  onMoveToFolder,
  onDeleteChat,
  onStopChat,
  onRename,
  onDelete,
  busy,
  generatingChatIds,
  titleMaxLength,
  nameMaxLength,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(title);
  const confirm = useConfirm();

  return (
    <section className={`liber-hist-group${open ? " is-open" : ""}`}>
      <div className="liber-hist-group-head">
        <button
          type="button"
          className="liber-hist-group-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className={`liber-hist-chev${open ? " is-open" : ""}`}>
            <IconChevron size={12} />
          </span>
          <span className="liber-hist-group-ico" aria-hidden>
            <IconFolder size={13} />
          </span>
          {renaming ? (
            <input
              className="liber-hist-rename"
              value={nameDraft}
              autoFocus
              maxLength={nameMaxLength}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => {
                onRename(nameDraft);
                setRenaming(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  onRename(nameDraft);
                  setRenaming(false);
                }
                if (e.key === "Escape") setRenaming(false);
              }}
            />
          ) : (
            <span className="liber-hist-group-title">{title}</span>
          )}
          <span className="liber-hist-group-count">{items.length}</span>
        </button>
        <div className="liber-hist-group-tools">
          <button
            type="button"
            className="liber-hist-act"
            title="Переименовать"
            aria-label="Переименовать папку"
            onClick={() => {
              setNameDraft(title);
              setRenaming(true);
            }}
          >
            <span className="liber-hist-act-glyph" aria-hidden>
              Aa
            </span>
          </button>
          <button
            type="button"
            className="liber-hist-act liber-hist-act-danger"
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
        <ul className="liber-hist-list">
          {items.length === 0 ? (
            <li className="liber-hist-empty-folder">Пусто</li>
          ) : (
            items.map((h) => (
              <SidebarRow
                key={h.id}
                item={h}
                folders={folders}
                busy={busy}
                generating={generatingChatIds.includes(h.id)}
                titleMaxLength={titleMaxLength}
                onOpen={() => onOpenHistory(h)}
                onTogglePin={() => onTogglePin(h.id)}
                onRename={(nextTitle) => onRenameChat(h.id, nextTitle)}
                onMoveToFolder={(fid) => onMoveToFolder(h.id, fid)}
                onDelete={() => onDeleteChat(h.id)}
                onStop={onStopChat ? () => onStopChat(h.id) : undefined}
              />
            ))
          )}
        </ul>
      ) : null}
    </section>
  );
}
