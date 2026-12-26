import { takenShortcuts } from "@nestor/os-integration";
import { meetingHelper } from "../meeting/meeting-helper";

// Mac key codes 0 to 53 in order, for the ANSI layout Electron also assumes.
const ANSI =
  "a s d f h g z x c v § b q w e r y t 1 2 3 4 6 5 = 9 7 - 8 0 ] o u [ i p enter l j ' k ; \\ , / n m . tab space ` backspace _ escape".split(
    " ",
  );
const NAMED: Record<string, number> = {
  return: 36,
  esc: 53,
  plus: 24,
  delete: 117,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};
const FUNCTION = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
const MODIFIERS: Record<string, number> = {
  command: 0x100,
  cmd: 0x100,
  commandorcontrol: 0x100,
  cmdorctrl: 0x100,
  super: 0x100,
  meta: 0x100,
  shift: 0x200,
  alt: 0x800,
  option: 0x800,
  control: 0x1000,
  ctrl: 0x1000,
};
const HELD = 0x100 | 0x200 | 0x800 | 0x1000;

function keyCode(key: string) {
  const code = NAMED[key] ?? ANSI.indexOf(key);
  if (code >= 0) return code;
  return /^f\d+$/.test(key) ? FUNCTION[Number(key.slice(1)) - 1] : undefined;
}

function pressed(accelerator: string) {
  const parts = accelerator.toLowerCase().split("+");
  const code = keyCode(parts.pop() ?? "");
  const held = parts.reduce((sum, part) => sum | (MODIFIERS[part] ?? 0), 0);
  return code === undefined ? undefined : code + ":" + held;
}

/**
 * Who has these shortcuts already, where macOS can tell: it accepts a clash
 * without an error, and never says when another app merely shares one.
 */
export async function takenOnMac(accelerators: readonly string[]) {
  const taken = new Map<string, "system" | "in_use">();
  if (process.platform !== "darwin" || !accelerators.length) return taken;
  const keys = new Map(accelerators.map((name) => [name, pressed(name)]));
  const found = await takenShortcuts(
    meetingHelper(),
    [...keys.values()].flatMap((key) => key ?? []),
  ).catch(() => ({ system: [], held: [] }));
  const list = (pairs: Array<[number, number]>) =>
    new Set(pairs.map(([code, held]) => code + ":" + (held & HELD)));
  const system = list(found.system);
  const held = list(found.held);
  for (const [name, key] of keys) {
    if (key && system.has(key)) taken.set(name, "system");
    else if (key && held.has(key)) taken.set(name, "in_use");
  }
  return taken;
}

/** A Mac's apps that read keys before others (Raycast): they may share shortcuts. */
export async function keyboardWatchers() {
  if (process.platform !== "darwin") return [];
  const found = await takenShortcuts(meetingHelper(), []).catch(() => ({
    watchers: [],
  }));
  return found.watchers;
}
