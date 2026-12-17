import type { LivePopupView } from "@nestor/contracts";

export const focusOutline =
  "relative after:absolute after:inset-0 after:rounded-[inherit] after:border-2 after:border-primary after:pointer-events-none";

export function watchPopupView(setView: (view: LivePopupView) => void) {
  const api = window.nestor.liveAssistant;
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
}
