import type { EditKey } from "@nestor/os-integration";

const NAMES: Record<number, string> = {
  8: "Backspace",
  33: "PageUp",
  34: "PageDown",
  35: "End",
  36: "Home",
  37: "Left",
  38: "Up",
  39: "Right",
  40: "Down",
  45: "Insert",
  46: "Delete",
};

/**
 * What a Mac's text boxes do, in Chromium's words. AppKit tells an app this
 * for each key it gets, and Nestor's gets none here. Shift with a key that
 * moves selects.
 */
const MAC: Record<string, string> = {
  Left: "moveLeft",
  Right: "moveRight",
  Up: "moveUp",
  Down: "moveDown",
  "Option+Left": "moveWordLeft",
  "Option+Right": "moveWordRight",
  "Option+Up": "moveParagraphBackward",
  "Option+Down": "moveParagraphForward",
  "Command+Left": "moveToLeftEndOfLine",
  "Command+Right": "moveToRightEndOfLine",
  "Command+Up": "moveToBeginningOfDocument",
  "Command+Down": "moveToEndOfDocument",
  Home: "scrollToBeginningOfDocument",
  End: "scrollToEndOfDocument",
  "Shift+Home": "moveToBeginningOfDocumentAndModifySelection",
  "Shift+End": "moveToEndOfDocumentAndModifySelection",
  "Option+PageUp": "movePageUp",
  "Option+PageDown": "movePageDown",
  "Shift+PageUp": "movePageUpAndModifySelection",
  "Shift+PageDown": "movePageDownAndModifySelection",
  Backspace: "deleteBackward",
  Delete: "deleteForward",
  "Option+Backspace": "deleteWordBackward",
  "Option+Delete": "deleteWordForward",
  "Command+Backspace": "deleteToBeginningOfLine",
  "Command+A": "selectAll",
  "Command+C": "copy",
  "Command+X": "cut",
  "Command+V": "paste",
  "Command+Shift+V": "pasteAndMatchStyle",
  "Command+Z": "undo",
  "Command+Shift+Z": "redo",
  "Control+A": "moveToBeginningOfParagraph",
  "Control+E": "moveToEndOfParagraph",
  "Control+B": "moveBackward",
  "Control+F": "moveForward",
  "Control+P": "moveUp",
  "Control+N": "moveDown",
  "Control+D": "deleteForward",
  "Control+H": "deleteBackward",
  "Control+K": "deleteToEndOfParagraph",
  "Control+Y": "yank",
};

function macCommand({ alt, shift, control, command }: Held, key: string) {
  const held = [
    ...(command ? ["Command"] : []),
    ...(control ? ["Control"] : []),
    ...(alt ? ["Option"] : []),
  ];
  const plain = MAC[[...held, key].join("+")];
  if (!shift) return plain;
  const own = MAC[[...held, "Shift", key].join("+")];
  if (own || !plain) return own;
  if (plain.startsWith("move")) return plain + "AndModifySelection";
  return plain.startsWith("delete") ? plain : undefined;
}

type Held = ReturnType<typeof heldWith>;
const heldWith = (modifiers: number) => ({
  alt: !!(modifiers & 1),
  shift: !!(modifiers & 2),
  control: !!(modifiers & 4),
  command: !!(modifiers & 8),
});

/** As Chromium's debugger numbers them. */
const numbered = ({ alt, shift, control, command }: Held) =>
  (alt ? 1 : 0) | (control ? 2 : 0) | (command ? 4 : 0) | (shift ? 8 : 0);

/**
 * The key press that does in a page's text box what `key` does in any other on
 * this computer; undefined for one that edits nothing, which the page never
 * gets. On Windows Chromium knows these keys itself.
 */
export function editingPress({ code, modifiers }: EditKey) {
  const held = heldWith(modifiers);
  const name = NAMES[code];
  const press = {
    type: "rawKeyDown",
    windowsVirtualKeyCode: code,
    modifiers: numbered(held),
  };
  if (process.platform !== "darwin")
    return name || (held.control && /[ACVXYZ]/u.test(String.fromCharCode(code)))
      ? press
      : undefined;
  const command = macCommand(held, name ?? String.fromCharCode(code));
  return command ? { ...press, commands: [command] } : undefined;
}

type ClipboardUse = "copy" | "cut" | "paste";

/** `code:modifiers` of the keys that use the clipboard. */
const CLIPBOARD: Record<string, ClipboardUse> =
  process.platform === "darwin"
    ? { "67:8": "copy", "88:8": "cut", "86:8": "paste", "86:10": "paste" }
    : {
        ...{ "67:4": "copy", "88:4": "cut", "86:4": "paste", "86:6": "paste" },
        // With Insert and Delete.
        ...{ "45:4": "copy", "46:2": "cut", "45:2": "paste" },
      };

export const clipboardUse = ({ code, modifiers }: EditKey) =>
  CLIPBOARD[code + ":" + modifiers];
