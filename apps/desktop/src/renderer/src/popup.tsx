import { createRoot } from "react-dom/client";
import { PopupRoute } from "./features/live-assistant/popup/popup-route";
import {
  applyAppearancePreference,
  getSystemPrefersDark,
  readStoredAppearanceTheme,
} from "./lib/theme";
import { TooltipProvider } from "./components/ui/tooltip";
import { installResizeHandles } from "./features/live-assistant/popup/resize-handles";
import "./styles/globals.css";

installResizeHandles();

applyAppearancePreference(
  readStoredAppearanceTheme() ?? "system",
  getSystemPrefersDark(),
);
createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <PopupRoute />
  </TooltipProvider>,
);
