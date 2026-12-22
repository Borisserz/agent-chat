/** Agent Chat — thin composition root wiring ChatWorkspace, SettingsDialog, modals, and lazy Admin. */

import { lazy, Suspense, useCallback, useState } from "react";
import { ChatWorkspace } from "../features/chat";
import {
  HelpModal,
  markReleaseSeen,
  RELEASE_VERSION,
  releaseIsUnseen,
  ReleaseSheet,
} from "../features/modals";
import { SettingsDialog, type SettingsTab } from "../features/settings";
import { SkeletonRows } from "../shared/ui/Skeleton";
import type { AuthUser } from "../types/auth";

const AdminTabContent = lazy(() => import("../features/admin/AdminTabContent"));

type AppProps = {
  currentUser: AuthUser | null;
  onSignOut?: () => void;
};

export default function App({ currentUser, onSignOut }: AppProps) {
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseUnseen, setReleaseUnseen] = useState(() => releaseIsUnseen());

  const handleOpenSettings = useCallback(() => setSettingsTab("profile"), []);
  const handleOpenAdmin = useCallback(() => setSettingsTab("archive"), []);
  const handleCloseSettings = useCallback(() => setSettingsTab(null), []);
  const handleOpenHelp = useCallback(() => setHelpOpen(true), []);
  const handleCloseHelp = useCallback(() => setHelpOpen(false), []);
  const handleOpenRelease = useCallback(() => {
    markReleaseSeen();
    setReleaseUnseen(false);
    setReleaseOpen(true);
  }, []);
  const handleCloseRelease = useCallback(() => setReleaseOpen(false), []);

  const renderAdminTab = useCallback(
    (props: {
      tab: "archive" | "usage" | "connection" | "general";
      initialArchiveUserId: string | null;
      onInspectUser: (userId: string) => void;
      onModelSaved: () => void;
    }) => (
      <Suspense fallback={<SkeletonRows count={4} />}>
        <AdminTabContent {...props} />
      </Suspense>
    ),
    [],
  );

  return (
    <div className="chat-app">
      <ChatWorkspace
        currentUser={currentUser}
        releaseVersion={RELEASE_VERSION}
        releaseUnseen={releaseUnseen}
        onOpenSettings={handleOpenSettings}
        onOpenAdmin={currentUser?.role === "admin" ? handleOpenAdmin : undefined}
        onOpenHelp={handleOpenHelp}
        onOpenRelease={handleOpenRelease}
        onSignOut={onSignOut}
      />

      <HelpModal open={helpOpen} onClose={handleCloseHelp} />
      <ReleaseSheet open={releaseOpen} onClose={handleCloseRelease} />

      <SettingsDialog
        open={settingsTab !== null}
        initialTab={settingsTab ?? "profile"}
        onClose={handleCloseSettings}
        currentUser={currentUser}
        renderAdminTab={renderAdminTab}
      />
    </div>
  );
}
