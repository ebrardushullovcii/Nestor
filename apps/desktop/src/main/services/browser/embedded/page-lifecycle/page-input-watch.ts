import { routeMainWindowZoomShortcut } from "../../../../setup/window-zoom";
import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { layout } from "../window/page-placement";
import { setPresentation } from "../window/presentation";
import { handleUserInput } from "../window/person-input";
import { closeTabFromKey } from "../tab-management/close-tab";

/** Tells the person's own clicks and keys in a tab from the agent's. */
export function watchPersonInput(state: BrowserState, page: BrowserPage): void {
  // Agent input arrives over CDP and never moves the pointer. Pages also
  // take native focus on their own (a script focusing a field, a new tab),
  // so focus with the pointer merely resting over the view is not the user:
  // watching an application fill in must never end it. Only a real click or
  // keypress on the page is the user stepping in.
  // Then the agent stops and their input lands, without a control button.
  page.contents.on("input-event", (_event, input) => {
    if (input.type === "mouseDown") handleUserInput(state, page.id, "pointer");
  });
  page.contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const mainContents = state.window?.webContents;
    if (
      mainContents &&
      !mainContents.isDestroyed() &&
      routeMainWindowZoomShortcut(event, input, mainContents)
    ) {
      layout(state);
      return;
    }
    // Native input-event reports rawKeyDown; before-input-event supplies
    // the same key code that was recorded before an automation dispatch.
    handleUserInput(state, page.id, "key", {
      code: input.code,
      key: input.key,
    });
    const mod = process.platform === "darwin" ? input.meta : input.control;
    if (input.key === "Escape" && !input.isComposing) {
      event.preventDefault();
      setPresentation(state, "minimized");
      layout(state);
      emit(state);
    }
    if (mod && input.key.toLowerCase() === "w") {
      event.preventDefault();
      void closeTabFromKey(state, page.id);
    }
    if (mod && input.key.toLowerCase() === "l") {
      event.preventDefault();
      state.window?.webContents.focus();
      state.window?.webContents.send("browser:focus-address");
    }
  });
}
