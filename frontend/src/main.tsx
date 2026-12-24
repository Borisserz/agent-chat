import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import { applyTheme, watchSystemTheme } from "./core/theme";
import { applyWinter } from "./core/winter";
import { AuthGate } from "./features/auth";
import { AppConfigProvider, ToastProvider } from "./shared/providers";
import { ConfirmProvider } from "./shared/ui/ConfirmModal";
import { ErrorBoundary } from "./shared/ui/ErrorBoundary";
import { WinterSnowCanvas } from "./shared/winter";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/shell.css";
import "./styles/sidebar.css";
import "./styles/chat.css";
import "./styles/code.css";
import "./styles/composer.css";
import "./styles/documents.css";
import "./styles/modals.css";
import "./styles/settings.css";
import "./styles/winter.css";

applyTheme();
applyWinter();
watchSystemTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <WinterSnowCanvas />
      <AppConfigProvider>
        <ToastProvider>
          <ConfirmProvider>
            <AuthGate>
              {({ user, onSignOut }) => (
                <App currentUser={user} onSignOut={onSignOut} />
              )}
            </AuthGate>
          </ConfirmProvider>
        </ToastProvider>
      </AppConfigProvider>
    </ErrorBoundary>
  </StrictMode>,
);
