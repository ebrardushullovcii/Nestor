import { createRoot } from "react-dom/client";
import { PinnedReference } from "./features/live-assistant/popup/pinned-reference";
import {
  applyAppearancePreference,
  getSystemPrefersDark,
  readStoredAppearanceTheme,
} from "./lib/theme";
import "./styles/globals.css";

// Static notes need the shared theme and Markdown, without the app router or stores.
applyAppearancePreference(
  readStoredAppearanceTheme() ?? "system",
  getSystemPrefersDark(),
);
const root = createRoot(document.getElementById("root")!);
void window.nestor.liveAssistant
  .readPin()
  .catch(() => null)
  .then((pin) => root.render(<PinnedReference pin={pin} />));
