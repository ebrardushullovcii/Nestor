import { createRoot } from "react-dom/client";
import { PopupRoute } from "./features/live-assistant/popup/popup-route";
import {
  applyAppearancePreference,
  getSystemPrefersDark,
  readStoredAppearanceTheme,
} from "./lib/theme";
import { installResizeHandles } from "./features/live-assistant/popup/resize-handles";
import "./styles/globals.css";
import "./styles/live-assistant.css";

document.documentElement.dataset.callWindow = "";

installResizeHandles();

applyAppearancePreference(
  readStoredAppearanceTheme() ?? "system",
  getSystemPrefersDark(),
);
createRoot(document.getElementById("root")!).render(<PopupRoute />);
