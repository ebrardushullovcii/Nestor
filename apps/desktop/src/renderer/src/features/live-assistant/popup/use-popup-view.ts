import type { LivePopupView } from "@nestor/contracts";
import { useEffect, useState } from "react";

/** Keep Esc local to assistant windows. No global key listener or call data for pins. */
export function usePopupView() {
  const [view, setView] = useState<LivePopupView>("normal");
  const api = window.nestor.liveAssistant;
  useEffect(() => {
    const unsubscribe = api.onPopupView(setView);
    void api.setPopupView("read");
    const restore = (event: KeyboardEvent) => {
      if (event.key === "Escape") void api.setPopupView("restore");
    };
    window.addEventListener("keydown", restore, true);
    return () => {
      window.removeEventListener("keydown", restore, true);
      unsubscribe();
    };
  }, [api]);
  return {
    view,
    focus: () => {
      if (view !== "focused") void api.setPopupView("focus");
    },
    outline:
      view === "focused"
        ? "relative after:absolute after:inset-0 after:rounded-[inherit] after:border-2 after:border-primary after:pointer-events-none"
        : "",
  };
}
