import type { LiveHotkeyAction, LiveHotkeyConflict } from "@nestor/contracts";
import {
  desktopPlatform,
  type DesktopPlatform,
} from "@renderer/components/workspace/platform";
import type { LiveViewState } from "../state/apply-live-event";

const aliases = new Map(
  Object.entries({
    command: "Cmd",
    cmd: "Cmd",
    control: "Ctrl",
    ctrl: "Ctrl",
    commandorcontrol: "CmdOrCtrl",
    cmdorctrl: "CmdOrCtrl",
    option: "Alt",
    alt: "Alt",
    shift: "Shift",
    altgr: "AltGr",
    win: "Super",
    super: "Super",
    meta: "Super",
    enter: "Enter",
    return: "Enter",
    escape: "Esc",
    esc: "Esc",
    backspace: "Backspace",
    delete: "Delete",
    up: "Up",
    down: "Down",
    left: "Left",
    right: "Right",
    pageup: "PageUp",
    pagedown: "PageDown",
    tab: "Tab",
    space: "Space",
    plus: "Plus",
    home: "Home",
    end: "End",
  }),
);
const macNames = new Map(
  Object.entries({
    Cmd: "Command",
    Super: "Command",
    Ctrl: "Control",
    Alt: "Option",
    Enter: "Return",
  }),
);
const macSymbols = new Map(
  Object.entries({
    Command: "⌘",
    Option: "⌥",
    Shift: "⇧",
    Control: "⌃",
    Return: "↩",
    Backspace: "⌫",
    Delete: "⌦",
  }),
);
const symbols = new Map(
  Object.entries({ Up: "↑", Down: "↓", Left: "←", Right: "→" }),
);
const inputs = new Map(
  [...macSymbols, ...symbols].map(([name, symbol]) => [symbol, name]),
);

function keyName(key: string, platform: DesktopPlatform) {
  const mac = platform === "darwin";
  if (key === "CmdOrCtrl") return mac ? "Command" : "Ctrl";
  if (mac) return macNames.get(key) ?? key;
  return key === "Super" && platform === "win32" ? "Win" : key;
}

// Accept the same names and symbols that appear in the guide. Electron gets
// accelerator tokens, never presentation glyphs or platform-specific spacing.
export function shortcutInput(text: string) {
  return text
    .split("+")
    .flatMap((part) => {
      const token = part.trim();
      const name = inputs.get(token[0] ?? "");
      // A copied tip can contain both the symbol and the word for one key.
      if (name && token.slice(1).trim().toLowerCase() === name.toLowerCase())
        return [name];
      return token.split(/(?<=[⌘⌥⇧⌃])/u);
    })
    .map((part) => {
      const trimmed = part.trim();
      const key = inputs.get(trimmed) ?? trimmed;
      return (
        aliases.get(key.toLowerCase()) ??
        (/^(?:[a-z]|f\d{1,2})$/iu.test(key) ? key.toUpperCase() : key)
      );
    })
    .join("+");
}

export function shortcutKeys(
  combo: string,
  platform = desktopPlatform(),
  style: "caps" | "hint" = "caps",
) {
  return shortcutInput(combo)
    .split("+")
    .map((key) => {
      const name = keyName(key, platform);
      const symbol =
        symbols.get(name) ??
        (platform === "darwin" ? macSymbols.get(name) : undefined);
      if (!symbol) return name;
      return style === "hint" ? symbol + " " + name : symbol;
    });
}

const mac = () => desktopPlatform() === "darwin";

/** Keys as the system writes them together: “⌥⇧” on a Mac, “Alt+Shift” elsewhere. */
export const keysText = (keys: readonly string[]) =>
  keys.join(mac() ? "" : "+");

/** “⌥⇧A” on a Mac, “Alt+Shift+A” elsewhere. */
export const shortcutText = (combo: string) => keysText(shortcutKeys(combo));

/** In letters too, because a Mac keyboard can’t type its symbols. */
const shortcutExample = () => (mac() ? "Option+Shift+A (⌥⇧A)" : "Alt+Shift+A");

export function shortcutHint(label: string, combo: string | null | undefined) {
  return combo
    ? label + " · " + shortcutKeys(combo, desktopPlatform(), "hint").join(" + ")
    : label;
}

/** What the bar, the strip and the shortcut send: also words no card shows yet. */
export const ANSWER_NOW =
  "Answer what they’ve said so far. Transcription continues.";

type Labels = Partial<Record<LiveHotkeyAction, string>>;

const ANSWERS = {
  answer_now: ANSWER_NOW,
  send_suggestion: "Answer the waiting question",
  dismiss_suggestion: "Dismiss the waiting question",
  scroll_up: "Scroll the answers up",
  scroll_down: "Scroll the answers down",
  ask_shorter: "Ask: shorter",
  ask_detail: "Ask: more detail",
  ask_code: "Ask: write the code",
  ask_simpler: "Ask: explain it simpler",
} satisfies Labels;

const CHAT = {
  toggle_typing: "Type to Nestor from the meeting, or stop",
  screenshot_and_answer: "Answer from a screenshot of the window in front",
  add_screenshot: "Add a screenshot to the chat, not sent yet",
  send_chat: "Send the chat. If empty, answer what they said",
} satisfies Labels;

const POPUP = {
  toggle_stealth: "Stealth on or off",
  toggle_popup: "Hide until the next question or answer, or show the popup",
  move_popup: "Move popup",
  toggle_layer: "Hide everything until you bring it back",
  toggle_shortcuts: "Show or hide the shortcut bar",
} satisfies Labels;

const CALL = {
  toggle_pause: "Pause or resume",
  quit_app: "Quit Nestor (press it twice)",
} satisfies Labels;

/** What each shortcut does, in every list of them. */
export const ACTION_LABEL: Record<LiveHotkeyAction, string> = {
  ...ANSWERS,
  ...CHAT,
  ...POPUP,
  ...CALL,
};

const actionsOf = (labels: Labels) => Object.keys(labels) as LiveHotkeyAction[];

/** The same groups in Settings and in the list of shortcuts. */
export const SHORTCUT_GROUPS = [
  { title: "Answers", actions: actionsOf(ANSWERS) },
  { title: "Typing and screenshots", actions: actionsOf(CHAT) },
  { title: "Popup and stealth", actions: actionsOf(POPUP) },
  { title: "The call", actions: actionsOf(CALL) },
] as const;

export function activeShortcut(
  view: Pick<LiveViewState, "settings" | "status">,
  action: LiveHotkeyAction,
) {
  return view.status.hotkeyConflicts.some(
    (c) => c.action === action && blocks(c),
  )
    ? null
    : view.settings.hotkeys[action];
}

/** Whether the shortcut doesn't work because of it. */
export const blocks = (conflict: Pick<LiveHotkeyConflict, "reason">) =>
  conflict.reason !== "shared";

export function shortcutConflict(reason: LiveHotkeyConflict["reason"]) {
  if (reason === "duplicate") return "Already used by another action.";
  if (reason === "system") return "macOS uses this shortcut.";
  if (reason === "in_use") return "Another app uses this shortcut.";
  if (reason === "shared")
    return "Another app uses this too. In a call it goes to Nestor first.";
  return "Invalid shortcut. Try " + shortcutExample() + ".";
}
