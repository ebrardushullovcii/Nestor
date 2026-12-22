import type { LivePopupView } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { watchPopupView } from "./popup-view";

/** Keep Esc local to assistant windows. No global key listener or call data for pins. */
export function usePopupView() {
  const [view, setView] = useState<LivePopupView>("normal");
  const api = window.nestor.liveAssistant;
  useEffect(() => watchPopupView(setView), []);
  return {
    view,
    focus: () => {
      if (view !== "focused")
        void api.setPopupView("focus").catch(() => undefined);
    },
  };
}
