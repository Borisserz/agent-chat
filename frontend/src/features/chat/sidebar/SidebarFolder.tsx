/** Collapsible sidebar folder group consuming SidebarActionsContext. */

import { memo, useCallback, useState } from "react";
import { useInlineRename } from "../../../shared/hooks/useInlineRename";
import { useConfirm } from "../../../shared/ui/ConfirmModal";
import { IconChevron, IconEdit, IconFolder, IconTrash } from "../../../shared/ui/icons";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { useSidebarActions } from "./SidebarActionsContext";
import { SidebarRowList } from "./SidebarRowList";

type Props = {
  folder: HistoryFolder;
  items: HistoryItem[];
  defaultOpen?: boolean;
};

export const SidebarFolder = memo(function SidebarFolder({
  folder,
  items,
  defaultOpen = false,
}: Props) {
  const { folderHandlers, folderNameMaxLength } = useSidebarActions();
  const [open, setOpen] = useState(defaultOpen);
  const onRename = useCallback(
    (name: string) => folderHandlers.onRenameFolder(folder.id, name),
    [folderHandlers, folder.id],
  );
  const rename = useInlineRename(folder.name, onRename);
  const confirm = useConfirm();

  return (
    <section className={`hist-group${open ? " is-open" : ""}`}>
      <div className="hist-group-head">
        {rename.renaming ? (
          <div className="hist-group-rename-row">
            <span className="hist-group-ico" aria-hidden="true">
              <IconFolder size={13} />
            </span>
            <input
              className="hist-rename"
              value={rename.draft}
              autoFocus
              maxLength={folderNameMaxLength}
              aria-label="Новое название папки"
              onChange={(e) => rename.setDraft(e.target.value)}
              onBlur={rename.commitRename}
              onKeyDown={rename.handleKeyDown}
            />
          </div>
        ) : (
          <>
            <button
              type="button"
              className="hist-group-toggle"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <span className={`hist-chev${open ? " is-open" : ""}`}>
                <IconChevron size={12} />
              </span>
              <span className="hist-group-ico" aria-hidden="true">
                <IconFolder size={13} />
              </span>
              <span className="hist-group-title">{folder.name}</span>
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
                <IconEdit size={13} />
              </button>
              <button
                type="button"
                className="hist-act hist-act-danger"
                title="Удалить папку"
                aria-label="Удалить папку"
                onClick={async () => {
                  const ok = await confirm({
                    title: "Удалить папку?",
                    eyebrow: "Папка",
                    message: `Удалить папку «${folder.name}»? Все чаты сохранятся в истории.`,
                    confirmLabel: "Удалить папку",
                    danger: true,
                  });
                  if (ok) {
                    folderHandlers.onDeleteFolder(folder.id);
                  }
                }}
              >
                <IconTrash size={13} />
              </button>
            </div>
          </>
        )}
      </div>
      <div className="hist-folder-body" aria-hidden={!open}>
        <div className="hist-folder-inner">
          <SidebarRowList items={items} className="hist-list" emptyLabel="Пусто" />
        </div>
      </div>
    </section>
  );
});
