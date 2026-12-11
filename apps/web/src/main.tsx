import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "@medveris/ui/styles.css";
import "./styles.css";
import { AuthProvider } from "./lib/auth";
import { App } from "./App";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { checkForUpdate } from "./lib/app-version";

const root = document.getElementById("root");
if (!root) throw new Error("Application root missing");
createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <UpdatePrompt />
        <App />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);

// Learn which release this tab was loaded from, so a later release can be offered as an update.
void checkForUpdate();

// Offline operation: keep the application shell available without a connection (production builds only).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
  });
}
