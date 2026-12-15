import { createRoot } from "react-dom/client";
import { PopupRoute } from "./features/live-assistant/popup/popup-route";
import {
  applyAppearancePreference,
  getSystemPrefersDark,
  readStoredAppearanceTheme,
} from "./lib/theme";
import "./styles/globals.css";

applyAppearancePreference(
  readStoredAppearanceTheme() ?? "system",
  getSystemPrefersDark(),
);
createRoot(document.getElementById("root")!).render(<PopupRoute />);
