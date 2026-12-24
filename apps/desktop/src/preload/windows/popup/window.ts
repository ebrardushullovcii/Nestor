import type { PopupBridge } from "../../popup";

// The popup's own typecheck (the tsconfig beside it) reads this instead of
// global.d.ts, so a screen that calls something the popup lacks fails to build.
declare global {
  interface Window {
    nestor: { liveAssistant: PopupBridge };
  }
}
