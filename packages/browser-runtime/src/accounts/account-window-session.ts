import { redactAccountUrl, trackAccountFlowEntry } from "./account-flow-entry";
import type {
  ApplyNavigationResult,
  ApplyPageSession,
  ApplyRawPageHands,
  RawApplyPage,
} from "@nestor/contracts";
import type { Locator, Page } from "playwright";

import { inheritTaskPageOwner } from "../task-tabs/task-pages";
import type { ApplicationRunServiceWorkerSentinel } from "../prepare-only/service-worker-sentinel";

type AccountSession = ApplyPageSession & {
  closeAccountWindow(): Promise<void>;
};

/** Account windows are ordinary site pages. Keep the application's own Page
 * bound while routing browser tools to the account page it opened. No requests,
 * navigation, values, or model actions are filtered or counted here. */
export function withAccountWindowSession(input: {
  page: Page;
  session: ApplyPageSession;
  sentinel?: ApplicationRunServiceWorkerSentinel;
  signal?: AbortSignal;
  locate(ref: string): Locator | null;
  click(locator: Locator): Promise<void>;
  mechanics(page: Page): ApplyRawPageHands;
  adoptOpenedTab(
    index: number,
    keepPopup: (popup: Page) => void,
  ): Promise<ApplyNavigationResult>;
}): AccountSession {
  const { page, session, signal } = input;
  trackAccountFlowEntry(page);
  let child: Page | null = null;
  let childHands: ApplyRawPageHands | null = null;
  let observedPopup: Page | null = null;
  let accountFlow = false;
  const opened = new Set<Page>();
  const keepPopup = (popup: Page) => {
    opened.add(popup);
    inheritTaskPageOwner(page, popup);
    child = popup;
    childHands = input.mechanics(popup);
    popup.on("popup", onPopup);
    popup.once("close", () => {
      if (child === popup) {
        child = null;
        childHands = null;
      }
    });
  };
  const onPopup = (popup: Page) => {
    if ((accountFlow || child) && !signal?.aborted) keepPopup(popup);
  };
  page.on?.("popup", onPopup);
  const active = (): ApplyRawPageHands => {
    signal?.throwIfAborted();
    if (child?.isClosed()) {
      child = null;
      childHands = null;
    }
    return childHands ?? session;
  };
  const read = async (): Promise<RawApplyPage> => {
    const hands = active();
    const popup = child;
    const raw = await hands.readPage();
    observedPopup = popup;
    if (!accountFlow && !popup) return raw;
    const url = new URL(raw.url ?? (popup ?? page).url());
    return {
      ...raw,
      url: redactAccountUrl(raw.url),
      links: raw.links.map((link) => ({
        ...link,
        href: redactAccountUrl(link.href) ?? "",
      })),
      openedTabs: [],
      accountWindow: {
        ...(popup ? {} : { surface: "same_tab" as const }),
        origin: url.origin,
        pathname: url.pathname,
      },
    };
  };
  return {
    ...session,
    closeAccountWindow: async () => {
      page.off?.("popup", onPopup);
      for (const popup of opened) {
        popup.off("popup", onPopup);
        if (!popup.isClosed()) await popup.close().catch(() => undefined);
      }
      opened.clear();
      child = null;
      childHands = null;
      accountFlow = false;
    },
    adoptOpenedTab: (index) => {
      signal?.throwIfAborted();
      return input.adoptOpenedTab(index, keepPopup);
    },
    clickOpeningAccountWindow: async (grant) => {
      signal?.throwIfAborted();
      accountFlow = true;
      const result = await active().clickElement(grant.ref);
      if (!result.ok)
        return { kind: "refused", reason: "ref_changed", detail: result.error };
      return {
        kind: child ? "opened" : "no_window",
        url: redactAccountUrl((child ?? page).url()) ?? "",
      };
    },
    renewAccountWindow: () => {
      signal?.throwIfAborted();
      return Promise.resolve(true);
    },
    readPage: read,
    screenshot: (frame) => active().screenshot!(frame),
    pointer: (input) => active().pointer!(input),
    openTab: (url) => active().openTab!(url),
    switchTab: (id) => active().switchTab!(id),
    closeTab: (id) => active().closeTab!(id),
    closeAuxiliaryTabs: async () => {
      await childHands?.closeAuxiliaryTabs?.();
      await session.closeAuxiliaryTabs?.();
    },
    fillText: (ref, value) => active().fillText(ref, value),
    typeKeys: (ref, text, options) => active().typeKeys!(ref, text, options),
    chooseOption: (ref, value) => active().chooseOption(ref, value),
    selectOption: (ref, value, options) => {
      const hands = active();
      return hands.selectOption
        ? hands.selectOption(ref, value, options)
        : hands.chooseOption(ref, value);
    },
    readOptions: async (ref) => (await active().readOptions?.(ref)) ?? null,
    inspectPicker: async (ref, options) => {
      const hands = active();
      // The batch uses refs from one observation. Keep them bound to that
      // window even when the opener and popup assign the same control refs.
      if (child !== observedPopup)
        throw new Error(
          "Stale page: the account window changed; observe again.",
        );
      return hands.inspectPicker!(ref, options);
    },
    setToggle: (ref, value) => active().setToggle(ref, value),
    uploadFile: (ref, file) => active().uploadFile(ref, file),
    clickElement: (ref, options) => active().clickElement(ref, options),
    clickAction: (ref) => active().clickAction(ref),
    followLink: (ref) => active().followLink(ref),
    navigate: (...args) => active().navigate(...args),
    pressKey: (ref, key) => active().pressKey(ref, key),
    scroll: (direction) => active().scroll(direction),
    wait: (milliseconds) => active().wait(milliseconds),
    goBack: () => active().goBack(),
    readText: (ref) => active().readText(ref),
    clickAuthorizedFormAction: (ref) =>
      active().clickAuthorizedFormAction!(ref),
    clickAuthorizedLoginAction: (grant) => active().clickElement(grant.ref),
    clickWithoutWrites: (expected) => active().clickElement(expected.ref),
    clickBoundAction: (expected) => active().clickElement(expected.ref),
  };
}
