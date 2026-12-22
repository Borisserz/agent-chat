/** Lazy-loaded entry point for admin-only Settings tabs. */

import { useEffect, useState } from "react";
import "../../styles/admin.css";
import { IconX } from "../../shared/ui/icons";
import { ArchiveSection } from "./ArchiveSection";
import { ConnectionSection } from "./ConnectionSection";
import { GeneralSection } from "./GeneralSection";
import { UsageSection } from "./UsageSection";

export type AdminTabId = "archive" | "usage" | "connection" | "general";

export type AdminTabContentProps = {
  tab: AdminTabId;
  initialArchiveUserId: string | null;
  onInspectUser: (userId: string) => void;
  onModelSaved: () => void;
};

export default function AdminTabContent({
  tab,
  initialArchiveUserId,
  onInspectUser,
  onModelSaved,
}: AdminTabContentProps) {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
  }, [tab]);

  return (
    <>
      {error ? (
        <div className="admin-panel-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="admin-error-dismiss"
            onClick={() => setError(null)}
            aria-label="Скрыть ошибку"
          >
            <IconX size={14} />
          </button>
        </div>
      ) : null}

      {tab === "archive" ? (
        <ArchiveSection
          onError={setError}
          initialUserId={initialArchiveUserId}
        />
      ) : null}

      {tab === "usage" ? (
        <UsageSection onError={setError} onSelectUser={onInspectUser} />
      ) : null}

      {tab === "connection" ? (
        <ConnectionSection onError={setError} onSaved={onModelSaved} />
      ) : null}

      {tab === "general" ? <GeneralSection onError={setError} /> : null}
    </>
  );
}
