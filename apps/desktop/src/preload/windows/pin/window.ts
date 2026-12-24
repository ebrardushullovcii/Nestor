import type { PinBridge, PinControls } from "../../pin";

// What a pinned answer's window has; see ../popup/window.ts.
declare global {
  interface Window {
    nestor: { liveAssistant: PinBridge; window: PinControls };
  }
}
