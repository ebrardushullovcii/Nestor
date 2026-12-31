import { setTimeout as delay } from "node:timers/promises";
import type {
  ApplyPageSession,
  ApplyNavigationResult,
  ApplyWriteResult,
  ApplyPickerOptions,
  ApplyInspectPickerOptions,
  ApplySelectOptionOptions,
} from "@nestor/contracts";
import { visiblePageText } from "../visible-page-text";
import { captureTab } from "./companion-snapshot";
import { CompanionTab } from "./companion-tab";
import {
  captureImage,
  dispatchPointer,
  keyStroke,
  upload,
} from "./companion-input";
import { choosePickerOption, pickerSource } from "./companion-picker";
import { companionSessionReaders } from "./companion-mailbox";
import { captureBackgroundLink } from "./companion-background-link";
import { trackPopups } from "./companion-popups";

import { clickFacts } from "./network/click-facts";
import type { CompanionTabOptions } from "./tab/tab-state";

export interface CompanionCdpPageOptions extends CompanionTabOptions {
  signal?: AbortSignal;
  onReturnToOpener?: () => void;
  /** Shared by the runtime for the lifetime of a binding, including a reopened page. */
  issued?: Set<string>;
}
type PageOperations =
  | "readMailboxSession"
  | "readProviderSessions"
  | "adoptOpenedTab"
  | "openTab"
  | "switchTab"
  | "closeTab"
  | "closeAuxiliaryTabs"
  | "watchFormMutations"
  | "screenshot"
  | "pointer"
  | "inspectPicker"
  | "selectOption"
  | "typeKeys"
  | "readOptions"
  | "readLinkedText";
type CompanionHands = ApplyPageSession &
  Required<Pick<ApplyPageSession, PageOperations>>;
export interface CompanionCdpPage extends CompanionHands {
  readonly session: ApplyPageSession;
  readonly sendAttempted: boolean;
  readonly active: CompanionTab;
  readonly primary: CompanionTab;
  readonly issued: Set<string>;
  setSignal(signal: AbortSignal | undefined): void;
  dispose(close?: boolean): Promise<void>;
  keepSendTab(): void;
}

const noop = () => Promise.resolve();
const success = (observedValue = ""): ApplyWriteResult => ({
  ok: true,
  observedValue,
});
function failure(error: unknown) {
  return {
    ok: false as const,
    error:
      error instanceof Error
        ? error.message
        : "This page operation could not finish.",
  };
}
const readValue = `el=>({
  value:el.type==="password"?"":el.value??el.innerText??"",
  checked:el.checked??(el.getAttribute("aria-checked")==="true"||el.getAttribute("aria-pressed")==="true")
})`;
export async function createCompanionCdpPage(
  options: CompanionCdpPageOptions,
): Promise<CompanionCdpPage> {
  const { transport, browserId } = options;
  const tabs = new Map<string, CompanionTab>();
  let signal = options.signal;
  const openers = new WeakMap<CompanionTab, CompanionTab>();
  const attach = async (tabId: number, opener?: CompanionTab) => {
    const tab = new CompanionTab({
      transport,
      browserId,
      prefix: tabId === options.tabId ? "" : "t" + tabId + "-",
      tabId,
      ...(options.onCommandTimeout
        ? { onCommandTimeout: options.onCommandTimeout }
        : {}),
      onDetach: (event) => {
        tabs.delete(String(tabId));
        // Closing a mailbox or a sign-in popup does not close the form.
        // Losing the primary page, a send tab or control of the task does.
        if (
          event.reason === "tab_closed" &&
          tabId !== options.tabId &&
          tab !== sendTab
        ) {
          if (tab === active) {
            active = opener && tabs.has(String(opener.id)) ? opener : primary;
            options.onReturnToOpener?.();
          }
          return;
        }
        options.onDetach?.(event);
      },
    });
    tab.signal = signal;
    if (opener) openers.set(tab, opener);
    tabs.set(String(tabId), tab);
    try {
      await tab.attach();
      return tab;
    } catch (error) {
      tabs.delete(String(tabId));
      await tab.dispose(true);
      throw error;
    }
  };
  const popups = trackPopups(transport, browserId, (id) =>
    tabs.has(String(id)),
  );
  const primary = await attach(options.tabId).catch(async (error: unknown) => {
    await popups.dispose(true);
    throw error;
  });
  let active = primary;
  let sendTab: CompanionTab | undefined;
  const write = async (
    operation: () => Promise<ApplyWriteResult>,
  ): Promise<ApplyWriteResult> => {
    try {
      active.check();
      return await operation();
    } catch (error) {
      return failure(error);
    }
  };
  const navigation = async (
    operation: () => Promise<void>,
  ): Promise<ApplyNavigationResult> => {
    try {
      active.check();
      await operation();
      await active.quiet();
      return { ok: true, url: await active.currentUrl() };
    } catch (error) {
      return failure(error);
    }
  };
  const navigate = (url: string) =>
    navigation(async () => {
      const result = await active.send<{ errorText?: string }>(
        "Page.navigate",
        { url },
      );
      if (result.errorText) throw new Error(result.errorText);
    });
  const readState = async (ref: string): Promise<ApplyWriteResult> => {
    const state = await active.element<{ value: string; checked: boolean }>(
      ref,
      readValue,
    );
    if (active.secretRefs.has(ref)) state.value = "";
    return {
      ok: true,
      observedValue: state.value,
      controlState: { present: true, ...state },
    };
  };
  const focus = async (ref: string, replace = false) => {
    await active.element(
      ref,
      `(el,replace)=>{
      el.focus();
      if(el.getRootNode().activeElement!==el) throw Error("Field could not be focused.");
      if(replace){
        if(typeof el.select==="function") el.select();
        else if(el.isContentEditable) {
          const range=document.createRange(); range.selectNodeContents(el);
          getSelection().removeAllRanges();getSelection().addRange(range);
        }
      }
    }`,
      replace,
    );
  };
  const typeKeys: NonNullable<ApplyPageSession["typeKeys"]> = (
    ref,
    value,
    settings,
  ) =>
    write(async () => {
      const replace = settings?.replace !== false;
      await focus(ref, replace);
      if (replace && !value) await keyStroke(active, "Backspace");
      for (const char of value) {
        if (char.length > 1)
          await active.send("Input.insertText", { text: char });
        else await keyStroke(active, char === "\n" ? "Enter" : char);
      }
      return readState(ref);
    });
  const click = (ref: string, settings?: { applicationSend: boolean }) =>
    write(async () => {
      const tab = active;
      const position = await tab.point(ref);
      const before = await tab.currentUrl();
      const watcher = tab.network.watch({
        send: !!settings?.applicationSend,
        origin: URL.parse(before)?.origin ?? "",
      });
      if (settings?.applicationSend) sendTab = tab;
      const sinceMs = tab.markBeforeClick();
      try {
        const background = position.opensTab && !settings?.applicationSend;
        let takeLink: Awaited<ReturnType<typeof captureBackgroundLink>>;
        let destination: string | undefined;
        try {
          await dispatchPointer(
            tab,
            { action: "click", x: position.x, y: position.y },
            background
              ? async () => {
                  takeLink = await captureBackgroundLink(tab, ref);
                }
              : undefined,
            background ? (process.platform === "darwin" ? 4 : 2) : 0,
          );
        } finally {
          // A handler can navigate the source, destroying its isolated world.
          // Never replay the click after a navigation or a transport error.
          destination = await takeLink?.().catch(() => undefined);
        }
        if (destination) {
          tab.check();
          await popups.openBackground(tab.id, destination);
        }
        if (settings?.applicationSend)
          await tab.waitForPostClickSettle(sinceMs, signal);
        else await tab.waitIfActiveAfterClick(sinceMs, signal);
        const after = await tab.currentUrl();
        return {
          ...success("Pressed"),
          clickFacts: clickFacts(before, after, await watcher.flush()),
        };
      } finally {
        watcher.stop();
      }
    });
  const inspect = async (
    ref: string,
    settings?: ApplyInspectPickerOptions,
  ): Promise<ApplyPickerOptions> => {
    settings?.signal?.throwIfAborted();
    const native = await active.element<boolean>(
      ref,
      "el=>el instanceof HTMLSelectElement",
    );
    const opened =
      !native &&
      (await active.element<boolean>(
        ref,
        "el=>el.getAttribute('aria-expanded')!=='true'",
      ));
    if (opened) {
      const result = await click(ref);
      if (!result.ok) throw new Error(result.error);
    }
    try {
      if (settings?.query && !native) {
        const result = await typeKeys(ref, settings.query);
        if (!result.ok) throw new Error(result.error);
        await active.quiet();
      }
      settings?.signal?.throwIfAborted();
      settings?.onProgress?.();
      return await active.element<ApplyPickerOptions>(
        ref,
        `el=>{
        const {options,search,native}=(${pickerSource})(el);
        return {options,searchable:!!search,totalCount:native?options.length:null}
      }`,
      );
    } finally {
      if (opened) await keyStroke(active, "Escape");
    }
  };
  const choose = (
    ref: string,
    label: string,
    settings?: ApplySelectOptionOptions,
  ) =>
    write(() =>
      choosePickerOption(active, ref, label, click, readState, settings),
    );
  const text = async (linked: boolean) => {
    const worlds = await active.refreshFrames();
    const values = await Promise.all(
      worlds.map((world) =>
        active.call<string>(
          world,
          `function(){return (${visiblePageText.toString()})(document.body,{linked:${linked}})}`,
        ),
      ),
    );
    return values.join("\n\n");
  };
  const closeAuxiliaryTabs = async (keepTabId?: string) => {
    await popups.closePending();
    // A board can open an employer tab which opens its own sign-in.
    // Closing the employer would strand the return from that sign-in.
    const retained = new Set<CompanionTab>();
    let current = keepTabId ? tabs.get(keepTabId) : undefined;
    while (current) {
      retained.add(current);
      current = openers.get(current);
    }
    for (const [id, tab] of tabs)
      if (tab !== primary && tab !== sendTab && !retained.has(tab)) {
        tabs.delete(id);
        if (tab === active) active = primary;
        await tab.dispose(true);
      }
  };
  const hands: CompanionHands = {
    ...companionSessionReaders(primary, () => [...tabs.values()]),
    async readPage() {
      const { page } = await captureTab(active);
      page.openedTabs = await popups.list();
      page.tabs = [...tabs].map(([id, tab]) => ({
        id,
        url: tab.url,
        title: tab.title,
        primary: tab === primary,
        active: tab === active,
      }));
      return page;
    },
    fillText: (ref, value) =>
      write(async () => {
        await active.element(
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
        return readState(ref);
      }),
    typeKeys,
    chooseOption: choose,
    selectOption: choose,
    inspectPicker: inspect,
    readOptions: async (ref) => (await inspect(ref)).options,
    setToggle: (ref, checked) =>
      write(async () => {
        const state = await active.element<{ checked: boolean }>(
          ref,
          readValue,
        );
        if (state.checked !== checked) {
          const position = await active.point(ref);
          await dispatchPointer(active, { action: "click", ...position });
        }
        const result = await readState(ref);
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
    uploadFile: (ref, file) => write(() => upload(active, ref, file)),
    clickAction: click,
    clickElement: click,
    clickAuthorizedFormAction: click,
    clickBoundAction: ({ ref }) => click(ref),
    clickWithoutWrites: ({ ref }) => click(ref),
    clickAuthorizedLoginAction: ({ ref }) => click(ref),
    checkAction: (ref) =>
      write(async () => {
        await active.point(ref);
        return success("Available");
      }),
    followLink: async (ref) => {
      try {
        return await navigate(await active.element<string>(ref, "el=>el.href"));
      } catch (error) {
        return failure(error);
      }
    },
    navigate,
    pressKey: (ref, key) =>
      write(async () => {
        if (ref) await focus(ref);
        await keyStroke(active, key);
        return success();
      }),
    scroll: (direction) =>
      write(async () => {
        const [main] = await active.refreshFrames();
        await active.call(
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
      await delay(ms, undefined, { signal });
      active.check();
    },
    goBack: () =>
      navigation(async () => {
        const history = await active.send<{
          currentIndex: number;
          entries: Array<{ id: number }>;
        }>("Page.getNavigationHistory");
        const previous = history.entries[history.currentIndex - 1];
        if (!previous) throw new Error("No previous page.");
        await active.send("Page.navigateToHistoryEntry", {
          entryId: previous.id,
        });
      }),
    readText: (ref) =>
      ref
        ? active.element<string>(ref, visiblePageText.toString())
        : text(false),
    readLinkedText: () => text(true),
    screenshot: (frame) => captureImage(active, frame),
    pointer: (input) =>
      write(async () => {
        await dispatchPointer(active, input);
        return success();
      }),
    adoptOpenedTab: (index) =>
      navigation(async () => {
        const { tabId, opener } = popups.claim(index);
        active = await attach(tabId, tabs.get(String(opener)));
      }),
    openTab: (url) =>
      navigation(async () => {
        const { tabId } = await transport.createTab({
          browserId,
          url,
          windowOf: primary.id,
        });
        active = await attach(tabId);
      }),
    switchTab: (id) =>
      navigation(() => {
        const tab = tabs.get(id);
        if (!tab) throw new Error("Tab is no longer available.");
        tab.check();
        // Changing the model's working tab doesn't require activating it in
        // Chrome. Only an explicit handoff should interrupt the person.
        active = tab;
        return Promise.resolve();
      }),
    closeTab: (id) =>
      navigation(async () => {
        const tab = tabs.get(id);
        if (!tab || tab === primary)
          throw new Error("Choose an auxiliary tab to close.");
        tabs.delete(id);
        if (tab === active) active = primary;
        await tab.dispose(true);
      }),
    closeAuxiliaryTabs,
    watchFormMutations: (origin, current, fieldAction) =>
      active.network.watch({ origin, current, fieldAction }),
    installPrepareOnlyGuard: noop,
    registerPreparedValue: noop,
    openIntermediateWriteWindow: noop,
    closeIntermediateWriteWindow: noop,
    closeUploadWindow: noop,
    drainIntermediateWrites: noop,
    readIntermediateWriteCount: () => 0,
    readBlockedAttempt: () => Promise.resolve(null),
    checkServiceWorker: () => Promise.resolve(null),
  };
  return {
    ...hands,
    session: hands,
    get sendAttempted() {
      return !!sendTab;
    },
    get active() {
      return active;
    },
    primary,
    issued: options.issued ?? new Set(),
    keepSendTab() {
      sendTab = active;
    },
    setSignal(next) {
      signal = next;
      for (const tab of tabs.values()) tab.signal = next;
    },
    async dispose(close = false) {
      await popups.dispose(close);
      await Promise.all([...tabs.values()].map((tab) => tab.dispose(close)));
      tabs.clear();
    },
  };
}
