import { showPinnedReference } from "./features/live-assistant/popup/pinned-reference";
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

// Static notes need the shared theme and Markdown, without the app router or stores.
applyAppearancePreference(
  readStoredAppearanceTheme() ?? "system",
  getSystemPrefersDark(),
);
showPinnedReference();
