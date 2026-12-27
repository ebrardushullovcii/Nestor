import { cva } from "class-variance-authority";
import type { CSSProperties } from "react";
import type { LivePopupCommand, LivePopupView } from "@nestor/contracts";
import { closesSomething } from "@renderer/components/ui/tooltip";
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

/** Moves the window by an empty part of it. */
export const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties;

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
  const unsubscribe = api.onPopupView(({ view, textSize }) => {
    setTextSize(textSize);
    setView(view);
  });
  // Only how the window looks; the next change brings it up to date.
  const look = (command: "read" | "restore") =>
    void api.setPopupView(command).catch(() => undefined);
  look("read");
  // After whatever is open had the key: closing a menu leaves the popup dimmed.
  const restore = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !closesSomething(event)) look("restore");
  };
  window.addEventListener("keydown", restore);
  return () => {
    window.removeEventListener("keydown", restore);
    unsubscribe();
  };
}
