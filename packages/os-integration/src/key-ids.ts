// Electron accelerators as the key helpers know a key: "key:modifiers".

const WINDOWS_NAMED: Record<string, number> = {
  space: 0x20,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  escape: 0x1b,
  esc: 0x1b,
  backspace: 0x08,
  delete: 0x2e,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  plus: 0xbb,
  "`": 0xc0,
  "-": 0xbd,
  "=": 0xbb,
  "[": 0xdb,
  "]": 0xdd,
  "\\": 0xdc,
  ";": 0xba,
  "'": 0xde,
  ",": 0xbc,
  ".": 0xbe,
  "/": 0xbf,
};
const WINDOWS_MODIFIER: Record<string, number> = {
  alt: 1,
  option: 1,
  shift: 2,
  control: 4,
  ctrl: 4,
  command: 4,
  cmd: 4,
  commandorcontrol: 4,
  cmdorctrl: 4,
  super: 8,
  meta: 8,
  // Windows reports AltGr as Control and Alt.
  altgr: 5,
};

/** A Mac keyboard's key codes, by where the keys are on a US layout. */
const MAC_CODES: Record<string, number> = {
  ..."asdfhgzxcv"
    .split("")
    .reduce<
      Record<string, number>
    >((all, key, at) => ({ ...all, [key]: at }), {}),
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  "=": 24,
  plus: 24,
  "9": 25,
  "7": 26,
  "-": 27,
  "8": 28,
  "0": 29,
  "]": 30,
  o: 31,
  u: 32,
  "[": 33,
  i: 34,
  p: 35,
  enter: 36,
  return: 36,
  l: 37,
  j: 38,
  "'": 39,
  k: 40,
  ";": 41,
  "\\": 42,
  ",": 43,
  "/": 44,
  n: 45,
  m: 46,
  ".": 47,
  tab: 48,
  space: 49,
  "`": 50,
  backspace: 51,
  escape: 53,
  esc: 53,
  home: 115,
  pageup: 116,
  delete: 117,
  end: 119,
  pagedown: 121,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};
const MAC_FUNCTION = [
  122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106,
  64, 79, 80, 90,
];
const MAC_MODIFIER: Record<string, number> = {
  alt: 1,
  option: 1,
  altgr: 1,
  shift: 2,
  control: 4,
  ctrl: 4,
  command: 8,
  cmd: 8,
  commandorcontrol: 8,
  cmdorctrl: 8,
  super: 8,
  meta: 8,
};

function parse(accelerator: string, modifiers: Record<string, number>) {
  const parts = accelerator.toLowerCase().split("+");
  const key = parts.pop() ?? "";
  let mods = 0;
  for (const part of parts) {
    const bit = modifiers[part];
    // A modifier not known here would make it another key: none rather than a wrong one.
    if (bit === undefined) return null;
    mods |= bit;
  }
  return { key, mods };
}

/** "vk:modifiers" for the Windows helper: Alt 1, Shift 2, Control 4, Windows 8. */
export function windowsKey(accelerator: string) {
  const parsed = parse(accelerator, WINDOWS_MODIFIER);
  if (!parsed) return null;
  const { key, mods } = parsed;
  const function_ = /^f([1-9]|1[0-9]|2[0-4])$/u.exec(key);
  const vk = /^[a-z0-9]$/u.test(key)
    ? key.toUpperCase().charCodeAt(0)
    : function_
      ? 0x6f + Number(function_[1])
      : WINDOWS_NAMED[key];
  return vk === undefined ? null : vk + ":" + mods;
}

/** "keycode:modifiers" for the Mac helper: Option 1, Shift 2, Control 4, Command 8. */
export function macKey(accelerator: string) {
  const parsed = parse(accelerator, MAC_MODIFIER);
  if (!parsed) return null;
  const { key, mods } = parsed;
  const function_ = /^f([1-9]|1[0-9]|20)$/u.exec(key);
  const code = function_
    ? MAC_FUNCTION[Number(function_[1]) - 1]
    : MAC_CODES[key];
  return code === undefined ? null : code + ":" + mods;
}

/** The helper's name for a shortcut on this computer. */
export const helperKey = (accelerator: string) =>
  process.platform === "darwin" ? macKey(accelerator) : windowsKey(accelerator);
