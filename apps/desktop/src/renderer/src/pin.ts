import { showPinnedReference } from "./features/live-assistant/popup/pinned-reference";
import { followAppearance } from "./lib/theme";
import { installEdges } from "./features/live-assistant/popup/resize-handles";
import "./styles/globals.css";

installEdges();

// Static notes need the shared theme and Markdown, without the app router or stores.
followAppearance();
showPinnedReference();
