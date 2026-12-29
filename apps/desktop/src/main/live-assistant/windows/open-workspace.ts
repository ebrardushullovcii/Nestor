import {
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  type LiveOpenTarget,
} from "@nestor/contracts";
import { showWindow } from "../../setup/background-window";
import { getRegisteredMainWindow } from "../../setup/finished-work-notifier-instance";

export function openWorkspace(target?: LiveOpenTarget) {
  const window = getRegisteredMainWindow();
  if (!window || window.isDestroyed()) return;
  showWindow(window);
  if (target) window.webContents.send(CHANNEL.openRound, target);
}
