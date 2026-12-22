import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { AuthGate } from "./features/auth/AuthGate";
import { ConfirmProvider } from "./shared/ConfirmModal";
import { ErrorBoundary } from "./shared/ErrorBoundary";
import { applyTheme, watchSystemTheme } from "./shared/theme";
import "./styles/tokens.css";
import "./styles/shell.css";
import "./styles/sidebar.css";
import "./styles/chat.css";
import "./styles/code.css";
import "./styles/composer.css";
import "./styles/modals.css";
import "./styles/admin.css";
import "./styles/admin-sections.css";

applyTheme();
watchSystemTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <ConfirmProvider>
        <AuthGate>
          {({ user, onSignOut }) => (
            <App currentUser={user} onSignOut={onSignOut} />
          )}
        </AuthGate>
      </ConfirmProvider>
    </ErrorBoundary>
  </StrictMode>,
);
