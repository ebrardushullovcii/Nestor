import type { KeyboardEvent } from "react";
import { desktopPlatform } from "@renderer/components/workspace/platform";

const NAMED: Record<string, string> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Home: "Home",
  End: "End",
  Enter: "Enter",
  Backspace: "Backspace",
  Delete: "Delete",
};
const SYMBOLS: Record<string, string> = {
  Space: "Space",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

/** The key without what Option or Shift make of it. A Mac names it by its place, Windows by its letter, as the shortcuts do. */
function plainKey({ code, keyCode }: KeyboardEvent) {
  const placed = /^(?:Key|Digit)(\w)$/u.exec(code)?.[1];
  if (!placed) return SYMBOLS[code];
  const typed = String.fromCharCode(keyCode);
  return desktopPlatform() !== "darwin" && /^[A-Z0-9]$/u.test(typed)
    ? typed
    : placed;
}

/** As it is written on this keyboard. */
export const CLEAR_KEY =
  desktopPlatform() === "darwin" ? "Delete" : "Backspace";
const clears = (key: string) => key === "Backspace" || key === "Delete";

const heldKeys = (event: KeyboardEvent) =>
  [
    event.metaKey && desktopPlatform() === "darwin" && "Cmd",
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
  ].filter((name) => name !== false);

/** Selecting, copying and undoing stay the field's. */
const edits = (event: KeyboardEvent, key: string) =>
  !event.altKey && "ACVXZ".includes(key);

/**
 * The shortcut pressed in a field, as Electron writes it, or undefined for a
 * key that is only typing or editing there. Empty turns the shortcut off.
 */
export function pressedKeys(
  event: KeyboardEvent,
  typing: boolean,
): string | undefined {
  if (event.getModifierState("AltGraph")) return undefined;
  const held = heldKeys(event);
  if (!typing && !held.length && clears(event.key)) return "";
  if (/^F\d{1,2}$/u.test(event.key)) return [...held, event.key].join("+");
  if (!held.some((name) => name !== "Shift")) return undefined;
  const named = NAMED[event.key];
  const key = named ?? plainKey(event);
  // Alt+Left alone moves by a word, for one.
  if (!key || (named ? held.length < 2 : edits(event, key))) return undefined;
  return [...held, key].join("+");
}
