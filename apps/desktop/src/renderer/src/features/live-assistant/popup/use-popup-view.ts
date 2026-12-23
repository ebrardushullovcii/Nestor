import type { LivePopupView } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { watchPopupView } from "./popup-view";

/** While this is shown, the window it is in is solid, whatever the opacity. */
export function useSolidPopup(needed = true) {
  useEffect(() => {
    if (!needed) return;
    const send = (solid: boolean) =>
      void window.nestor.liveAssistant
        .setPopupView({ solid })
        .catch(() => undefined);
    send(true);
    return () => send(false);
  }, [needed]);
}

/** Keep Esc local to assistant windows. No global key listener or call data for pins. */
export function usePopupView() {
  const [view, setView] = useState<LivePopupView>("normal");
  useEffect(() => watchPopupView(setView), []);
  return view;
}
