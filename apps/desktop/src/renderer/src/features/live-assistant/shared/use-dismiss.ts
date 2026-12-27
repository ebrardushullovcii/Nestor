import { useEffect, useRef, type RefObject } from "react";

/** What is open here, innermost last. Escape closes one at a time. */
const open: object[] = [];

/** A menu or list drawn over the page closes itself before anything under it. Tooltips don't count. */
const menuAbove = (box: HTMLElement | null) =>
  [...document.querySelectorAll("[data-radix-popper-content-wrapper]")].some(
    (layer) => !layer.querySelector('[role="tooltip"]') && !layer.contains(box),
  );

/** Closes with Escape and, with `outside`, a press anywhere else in the window. */
export function useDismiss(
  box: RefObject<HTMLElement | null>,
  close: () => void,
  { outside = false } = {},
) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const layer = {};
    open.push(layer);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || open.at(-1) !== layer) return;
      if (menuAbove(box.current)) return;
      event.preventDefault();
      latest.current();
    };
    const pressed = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) latest.current();
    };
    // Before a popover around this sees the key and closes too.
    window.addEventListener("keydown", escape, true);
    if (outside) window.addEventListener("pointerdown", pressed, true);
    return () => {
      open.splice(open.indexOf(layer), 1);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pointerdown", pressed, true);
    };
  }, [box, outside]);
}
