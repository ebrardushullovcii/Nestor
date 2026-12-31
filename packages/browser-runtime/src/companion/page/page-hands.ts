import { setTimeout as delay } from "node:timers/promises";
import type {
  ApplyInspectPickerOptions,
  ApplySelectOptionOptions,
} from "@nestor/contracts";
import { visiblePageText } from "../../page/visible-page-text";
import { captureTab } from "../companion-snapshot";
import {
  captureImage,
  dispatchPointer,
  keyStroke,
  upload,
} from "../companion-input";
import type { TabGroup } from "./tab-group";
import { type CompanionHands, attachTab, closeOtherTabs } from "./tab-group";
import {
  success,
  failure,
  tryWrite,
  tryNavigation,
  navigateTo,
} from "./try-operations";
import {
  readValue,
  readFieldState,
  focusField,
  typeText,
  clickControl,
  inspectPicker,
  chooseOption,
  readVisiblePageText,
} from "./field-actions";

const noop = () => Promise.resolve();

export const writingHands = (group: TabGroup) =>
  ({
    fillText: (ref, value) =>
      tryWrite(group, async () => {
        await group.active.element(
          ref,
          `(el,value)=>{
        el.focus();
        if(el.isContentEditable)el.innerText=value;
        else if(el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement) {
          if(el.readOnly || el.disabled)throw Error("Field is not editable.");
          el.value=value;
        }else throw Error("This is not a text field.");
        el.dispatchEvent(new InputEvent("input",{bubbles:true,composed:true,inputType:"insertReplacementText",data:value}));
        el.dispatchEvent(new Event("change",{bubbles:true}));
      }`,
          value,
        );
        return readFieldState(group, ref);
      }),
    typeKeys: (ref, value, settings) => typeText(group, ref, value, settings),
    chooseOption: (
      ref: string,
      label: string,
      settings?: ApplySelectOptionOptions,
    ) => chooseOption(group, ref, label, settings),
    selectOption: (ref, label, settings) =>
      chooseOption(group, ref, label, settings),
    setToggle: (ref, checked) =>
      tryWrite(group, async () => {
        const state = await group.active.element<{ checked: boolean }>(
          ref,
          readValue,
        );
        if (state.checked !== checked) {
          const position = await group.active.point(ref);
          await dispatchPointer(group.active, { action: "click", ...position });
        }
        const result = await readFieldState(group, ref);
        if (result.controlState?.checked !== checked)
          return {
            ok: false,
            error: "The toggle did not retain the requested state.",
            ...(result.controlState
              ? { controlState: result.controlState }
              : {}),
          };
        return { ...result, observedValue: String(checked) };
      }),
    uploadFile: (ref, file) =>
      tryWrite(group, () => upload(group.active, ref, file)),
    pressKey: (ref, key) =>
      tryWrite(group, async () => {
        if (ref) await focusField(group, ref);
        await keyStroke(group.active, key);
        return success();
      }),
    scroll: (direction) =>
      tryWrite(group, async () => {
        const [main] = await group.active.refreshFrames();
        await group.active.call(
          main!,
          `function(direction){
        if(direction==="top" || direction==="bottom")scrollTo(0,direction==="top"?0:document.documentElement.scrollHeight);
        else scrollBy(0,innerHeight*(direction==="up"?-0.85:0.85));
      }`,
          [direction],
        );
        return success();
      }),
    wait: async (ms) => {
      await delay(ms, undefined, { signal: group.signal });
      group.active.check();
    },
  }) satisfies Partial<CompanionHands>;

export const clickingHands = (group: TabGroup) => {
  const click = (ref: string, settings?: { applicationSend: boolean }) =>
    clickControl(group, ref, settings);
  const clickRef = ({ ref }: { ref: string }) => clickControl(group, ref);
  return {
    clickAction: click,
    clickElement: click,
    clickAuthorizedFormAction: click,
    clickBoundAction: clickRef,
    clickWithoutWrites: clickRef,
    clickAuthorizedLoginAction: clickRef,
    checkAction: (ref) =>
      tryWrite(group, async () => {
        await group.active.point(ref);
        return success("Available");
      }),
    followLink: async (ref) => {
      try {
        return await navigateTo(
          group,
          await group.active.element<string>(ref, "el=>el.href"),
        );
      } catch (error) {
        return failure(error);
      }
    },
    navigate: (url) => navigateTo(group, url),
    goBack: () =>
      tryNavigation(group, async () => {
        const history = await group.active.send<{
          currentIndex: number;
          entries: Array<{ id: number }>;
        }>("Page.getNavigationHistory");
        const previous = history.entries[history.currentIndex - 1];
        if (!previous) throw new Error("No previous page.");
        await group.active.send("Page.navigateToHistoryEntry", {
          entryId: previous.id,
        });
      }),
  } satisfies Partial<CompanionHands>;
};

export const readingHands = (group: TabGroup) =>
  ({
    async readPage() {
      const { page } = await captureTab(group.active);
      page.openedTabs = await group.popups.list();
      page.tabs = [...group.tabs].map(([id, tab]) => ({
        id,
        url: tab.url,
        title: tab.title,
        primary: tab === group.primary,
        active: tab === group.active,
      }));
      return page;
    },
    inspectPicker: (ref: string, settings?: ApplyInspectPickerOptions) =>
      inspectPicker(group, ref, settings),
    readOptions: async (ref) => (await inspectPicker(group, ref)).options,
    readText: (ref) =>
      ref
        ? group.active.element<string>(ref, visiblePageText.toString())
        : readVisiblePageText(group, false),
    readLinkedText: () => readVisiblePageText(group, true),
    screenshot: (frame) => captureImage(group.active, frame),
    pointer: (input) =>
      tryWrite(group, async () => {
        await dispatchPointer(group.active, input);
        return success();
      }),
  }) satisfies Partial<CompanionHands>;

export const tabHands = (group: TabGroup) =>
  ({
    adoptOpenedTab: (index) =>
      tryNavigation(group, async () => {
        const { tabId, opener } = group.popups.claim(index);
        group.active = await attachTab(
          group,
          tabId,
          group.tabs.get(String(opener)),
        );
      }),
    openTab: (url) =>
      tryNavigation(group, async () => {
        const { tabId } = await group.options.transport.createTab({
          browserId: group.options.browserId,
          url,
          windowOf: group.primary.id,
        });
        group.active = await attachTab(group, tabId);
      }),
    switchTab: (id) =>
      tryNavigation(group, () => {
        const tab = group.tabs.get(id);
        if (!tab) throw new Error("Tab is no longer available.");
        tab.check();
        // Changing the model's working tab doesn't require activating it in
        // Chrome. Only an explicit handoff should interrupt the person.
        group.active = tab;
        return Promise.resolve();
      }),
    closeTab: (id) =>
      tryNavigation(group, async () => {
        const tab = group.tabs.get(id);
        if (!tab || tab === group.primary)
          throw new Error("Choose an auxiliary tab to close.");
        group.tabs.delete(id);
        if (tab === group.active) group.active = group.primary;
        await tab.dispose(true);
      }),
    closeAuxiliaryTabs: (keepTabId) => closeOtherTabs(group, keepTabId),
  }) satisfies Partial<CompanionHands>;

/** Prepare-only guards belong to the built-in browser; here they have nothing to do. */
export const guardHands = (group: TabGroup) =>
  ({
    watchFormMutations: (origin, current, fieldAction) =>
      group.active.network.watch({ origin, current, fieldAction }),
    installPrepareOnlyGuard: noop,
    registerPreparedValue: noop,
    openIntermediateWriteWindow: noop,
    closeIntermediateWriteWindow: noop,
    closeUploadWindow: noop,
    drainIntermediateWrites: noop,
    readIntermediateWriteCount: () => 0,
    readBlockedAttempt: () => Promise.resolve(null),
    checkServiceWorker: () => Promise.resolve(null),
  }) satisfies Partial<CompanionHands>;
