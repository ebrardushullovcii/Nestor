import { cva } from "class-variance-authority";
import type { LivePopupCommand, LivePopupView } from "@nestor/contracts";
import { failureText } from "../shared/failure-text";

/** A slim column of icons: beside the answers, or a window of its own. */
export const toolbarVariants = cva(
  "flex w-11 shrink-0 flex-col items-center gap-1 py-2 [scrollbar-width:none]",
  {
    variants: {
      layout: {
        floating: "overflow-y-auto",
        docked: "border-l border-(--surface-panel-border)",
      },
    },
    defaultVariants: { layout: "docked" },
  },
);

/** Moves the window by an empty part of it: `resize-handles.ts` hears the press. */
export const movesWindow = { "data-moves-window": "" };

const PROBLEM = "popup-problem";

/** Runs a button of the strip or its menu; the popup says when it didn’t work. */
export function popupAttempt(action: () => Promise<unknown>) {
  const say = (detail: string) =>
    window.dispatchEvent(new CustomEvent(PROBLEM, { detail }));
  say("");
  void Promise.resolve()
    .then(action)
    .catch((reason: unknown) => say(failureText(reason)));
}

export function watchPopupProblem(show: (message: string) => void) {
  const receive = (event: Event) => show((event as CustomEvent<string>).detail);
  window.addEventListener(PROBLEM, receive);
  return () => window.removeEventListener(PROBLEM, receive);
}

export const popupSend = (command: LivePopupCommand) =>
  popupAttempt(() => window.nestor.liveAssistant.setPopupView(command));

type ToolbarCommand = Extract<LivePopupCommand, { toolbar: string }>["toolbar"];
export const popupCommand = (toolbar: ToolbarCommand) => popupSend({ toolbar });

/** Every pane that was scrolled has the same words at its top after `change`. */
function keepPlaces(change: () => void) {
  const places = [...document.querySelectorAll("*")]
    .filter((pane) => pane.scrollTop > 0)
    .map((pane) => {
      const { top } = pane.getBoundingClientRect();
      const words = [...pane.querySelectorAll("p, li, pre")].find(
        (block) => block.getBoundingClientRect().bottom > top,
      );
      const box = words?.getBoundingClientRect();
      return { pane, top, words, read: box ? (top - box.top) / box.height : 0 };
    });
  change();
  for (const { pane, top, words, read } of places) {
    if (!words) continue;
    const box = words.getBoundingClientRect();
    pane.scrollTop += box.top + read * box.height - top;
  }
}

/** For `reading-text`, in whichever popup window this is. */
function setTextSize(percent: number) {
  const { style } = document.documentElement;
  const size = String(percent / 100);
  if (style.getPropertyValue("--reading-size") === size) return;
  keepPlaces(() => style.setProperty("--reading-size", size));
}

export function watchPopupView(setView: (view: LivePopupView) => void) {
  const api = window.nestor.liveAssistant;
  const unsubscribe = api.onPopupView(({ view, textSize, plainCursor }) => {
    setTextSize(textSize);
    document.documentElement.toggleAttribute("data-plain-cursor", plainCursor);
    setView(view);
  });
  // Only how the window looks; the next change brings it up to date.
  void api.setPopupView("read").catch(() => undefined);
  return unsubscribe;
}
