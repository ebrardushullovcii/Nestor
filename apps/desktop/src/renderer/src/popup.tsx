import { createRoot } from "react-dom/client";
import { ProviderDialog } from "./features/live-assistant/models/provider-dialog";
import { PopupRoute } from "./features/live-assistant/popup/popup-route";
import {
  applyAppearancePreference,
  getSystemPrefersDark,
  readStoredAppearanceTheme,
} from "./lib/theme";
import { TooltipProvider } from "./components/ui/tooltip";
import { installEdges } from "./features/live-assistant/popup/resize-handles";
import "./styles/globals.css";

installEdges();

applyAppearancePreference(
  readStoredAppearanceTheme() ?? "system",
  getSystemPrefersDark(),
);
createRoot(document.getElementById("root")!).render(
  // A tip that waits for the pointer to come to it would stay when that left the window.
  <TooltipProvider disableHoverableContent>
    <PopupRoute />
    <ProviderDialog />
  </TooltipProvider>,
);
