import type {
  LiveAssistantSettings,
  LiveHotkeyAction,
  LiveHotkeyConflict,
} from "@nestor/contracts";

const MODIFIERS = new Set([
  "command",
  "cmd",
  "control",
  "ctrl",
  "commandorcontrol",
  "cmdorctrl",
  "alt",
  "option",
  "altgr",
  "shift",
  "super",
  "meta",
]);
const NAMED_KEY =
  /^([a-z0-9]|f([1-9]|1[0-9]|2[0-4])|space|tab|enter|return|escape|esc|backspace|delete|up|down|left|right|home|end|pageup|pagedown|plus)$/u;
const SYMBOL_KEYS = new Set([
  "`",
  "-",
  "=",
  "[",
  "]",
  "\\",
  ";",
  "'",
  ",",
  ".",
  "/",
]);

export interface HotkeyBinding {
  readonly action: LiveHotkeyAction;
  readonly accelerator: string;
}

/** They type nothing, so they work without a modifier. */
const FUNCTION_KEY = /^f([1-9]|1[0-9]|2[0-4])$/u;

/** True for an Electron accelerator: a key with at least one modifier, or a function key. */
function isValidAccelerator(accelerator: string): boolean {
  const parts = accelerator.toLowerCase().split("+");
  const key = parts.pop() ?? "";
  return (
    (parts.length > 0 || FUNCTION_KEY.test(key)) &&
    parts.every((part) => MODIFIERS.has(part)) &&
    (NAMED_KEY.test(key) || SYMBOL_KEYS.has(key))
  );
}

const normalize = (accelerator: string) =>
  accelerator.toLowerCase().split("+").sort().join("+");

/** The same two modifiers with every other letter: free ones replace a clash. */
export const otherShortcuts = () =>
  [..."KLJMGBNUYOIRTEWQCXZF"].map((key) => "Alt+Shift+" + key);

/** Which hotkeys to register, and which settings can't be used as written. */
export function planHotkeys(hotkeys: LiveAssistantSettings["hotkeys"]): {
  bindings: HotkeyBinding[];
  conflicts: LiveHotkeyConflict[];
} {
  const bindings: HotkeyBinding[] = [];
  const conflicts: LiveHotkeyConflict[] = [];
  const taken = new Set<string>();
  for (const [action, accelerator] of Object.entries(hotkeys) as Array<
    [LiveHotkeyAction, string | null]
  >) {
    if (accelerator === null) continue;
    if (!isValidAccelerator(accelerator))
      conflicts.push({ action, accelerator, reason: "invalid" });
    else if (taken.has(normalize(accelerator)))
      conflicts.push({ action, accelerator, reason: "duplicate" });
    else {
      taken.add(normalize(accelerator));
      bindings.push({ action, accelerator });
    }
  }
  return { bindings, conflicts };
}
