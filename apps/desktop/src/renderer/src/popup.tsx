import { createRoot } from "react-dom/client";
import { ProviderDialog } from "./features/live-assistant/models/provider-dialog";
import { PopupRoute } from "./features/live-assistant/popup/popup-route";
import { followAppearance } from "./lib/theme";
import { DialogGround } from "./components/ui/dialog";
import { TooltipProvider } from "./components/ui/tooltip";
import { installEdges } from "./features/live-assistant/popup/resize-handles";
import "./styles/globals.css";

installEdges();

followAppearance();
createRoot(document.getElementById("root")!).render(
  // A tip that waits for the pointer to come to it would stay when that left the window.
  <TooltipProvider disableHoverableContent>
    <DialogGround value="fill">
      <PopupRoute />
      <ProviderDialog />
    </DialogGround>
  </TooltipProvider>,
);
