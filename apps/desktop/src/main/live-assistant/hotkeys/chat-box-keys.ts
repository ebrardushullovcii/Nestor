import type { EditKey } from "@nestor/os-integration";
import { BrowserWindow, clipboard, type WebContents } from "electron";
import { pictureTaken } from "../meeting/screen-capture";
import type { PopupWindow } from "../popup/popup-window";
import { clipboardUse, editingPress } from "./editing-keys";

/** The popup's page while it is typed in. */
function openPage(window: BrowserWindow, gone: () => void) {
  const { webContents } = window;
  const editor = webContents.debugger;
  let left = () => {};
  // Chromium never answers what a page that crashed or was loaded again was asked.
  const lost = new Promise<never>((_, reject) => {
    left = () => {
      reject(new Error("The popup's page went."));
      gone();
    };
  });
  lost.catch(() => undefined);
  webContents.once("destroyed", left);
  webContents.once("render-process-gone", left);
  webContents.once("did-navigate", left);
  const ask = (method: string, params: object) =>
    Promise.race([editor.sendCommand(method, params), lost]);
  const press = (params: object) => ask("Input.dispatchKeyEvent", params);
  /** Reads the box, which has the cursor. */
  async function read(what: string) {
    const expression = `(({ value, selectionStart, selectionEnd }) => ${what})(document.activeElement)`;
    const answer: unknown = await ask("Runtime.evaluate", { expression });
    return (answer as { result: { value?: unknown } }).result.value;
  }
  return {
    async begin() {
      if (!editor.isAttached()) editor.attach("1.3");
      // The box shows its cursor and selection, as if the window had the keyboard.
      await ask("Emulation.setFocusEmulationEnabled", { enabled: true });
    },
    /** Letter by letter, as a keyboard's, so undo takes back what it does anywhere. */
    async text(text: string) {
      for (const letter of text)
        await press({ type: "keyDown", text: letter === "\n" ? "\r" : letter });
    },
    press,
    insert: (text: string) => ask("Input.insertText", { text }),
    empty: async () => !(await read("value.trim()")),
    selected: async () =>
      String(await read("value.slice(selectionStart, selectionEnd)")),
    end() {
      if (window.isDestroyed()) return;
      webContents.off("destroyed", left);
      webContents.off("render-process-gone", left);
      webContents.off("did-navigate", left);
      if (editor.isAttached()) editor.detach();
      // Each key also told the page that it has the keyboard, which stays without this.
      if (!window.isFocused()) window.blurWebView();
    },
  };
}

type Page = ReturnType<typeof openPage>;

/**
 * Copies, cuts and pastes in stealth. A page in front hears of each change of
 * the clipboard, so what is copied then stays in Nestor, and is pasted until
 * something else is copied anywhere.
 */
function unseenClipboard() {
  /** What the computer's clipboard holds; of a picture, only that it is one. */
  const copied = async () =>
    `${await clipboard.has("image/png")} ${await clipboard.readText()}`;
  let kept: { text: string; over: string } | undefined;
  return async (page: Page, key: EditKey) => {
    const use = clipboardUse(key);
    if (!use) return false;
    if (use === "paste") {
      if (!kept || (await copied()) !== kept.over) return false;
      await page.insert(kept.text);
      return true;
    }
    const text = await page.selected();
    if (!text) return true;
    kept = { text, over: await copied() };
    if (use === "cut") await page.insert("");
    return true;
  };
}

/** A popup that isn't open yet is within this. */
const READY_MS = 5_000;

/** Has the chat put the cursor in its box, and waits until it says so. */
function chatWithCursor(popup: PopupWindow) {
  let answer: ((chat: WebContents) => void) | undefined;
  return {
    ready: (chat: WebContents) => answer?.(chat),
    open: () =>
      new Promise<BrowserWindow>((resolve, reject) => {
        const fail = () =>
          reject(new Error("The popup's chat box didn't open."));
        const late = setTimeout(fail, READY_MS);
        answer = (chat) => {
          clearTimeout(late);
          const window = BrowserWindow.fromWebContents(chat);
          if (window) resolve(window);
          else fail();
        };
        popup.tellChat({ type: "typing", on: true });
      }),
  };
}

/**
 * Types in the popup's chat box through Chromium's own editor, so every key
 * does what it does in any text box, while the meeting keeps the keyboard: only
 * the page is told that it has it, and only while typing. The box owns the
 * words. Each step waits for the one before, so keys stay in order, also
 * around a paste, and what is sent holds every letter typed before it.
 * `gone`: the page can't be typed in any more.
 */
export function createChatBoxKeys(popup: PopupWindow, gone: () => void) {
  const chat = chatWithCursor(popup);
  const unseen = unseenClipboard();
  let page: Page | undefined;
  let steps: Promise<unknown> = Promise.resolve();
  function next(step: () => unknown) {
    steps = steps.then(step).catch((error: unknown) => {
      console.error("[Hotkeys] Typing in the popup failed.", error);
      gone();
    });
  }
  return {
    ready: chat.ready,
    open: () =>
      next(async () => {
        if (page) return;
        page = openPage(await chat.open(), gone);
        await page.begin();
      }),
    text: (text: string) => next(() => page?.text(text)),
    edit: (key: EditKey) =>
      next(async () => {
        const press = editingPress(key);
        if (!page || !press) return;
        if (popup.stealth() && (await unseen(page, key))) return;
        await page.press(press);
      }),
    /** The box's own Enter: it sends what it holds, with a screenshot on its way. */
    enter: () =>
      next(async () => {
        if (await pictureTaken())
          await page?.press({ type: "rawKeyDown", key: "Enter" });
      }),
    /** Once every key so far is in the box. */
    after: next,
    /** Nothing in the box waits to be sent. */
    empty: () =>
      new Promise<boolean>((resolve) =>
        next(async () => resolve(!page || (await page.empty()))),
      ),
    close: () =>
      next(() => {
        page?.end();
        page = undefined;
        popup.tellChat({ type: "typing", on: false }, false);
      }),
  };
}
