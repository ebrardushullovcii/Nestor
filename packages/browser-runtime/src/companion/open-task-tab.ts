import { whileActive } from "./while-active";
import {
  createCompanionCdpPage,
  type CompanionCdpPage,
} from "./companion-cdp-page";
import type {
  CompanionTabDetachedEvent,
  CompanionTransport,
} from "./companion-transport";

/** Opens an address in its own tab of the person's browser, ready to work in. */
export async function openTaskTab(
  transport: CompanionTransport,
  {
    browserId,
    url,
    signal,
    controller,
    onDetach,
  }: {
    browserId: string;
    url: string;
    /** Stops opening the tab and the work in it. */
    signal?: AbortSignal | undefined;
    /** The tab's own stop, used when the browser lets go of it. */
    controller: AbortController;
    onDetach?: (event: CompanionTabDetachedEvent) => void;
  },
): Promise<CompanionCdpPage> {
  const target = new URL(url);
  if (
    !["https:", "http:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    throw new Error("Only website pages can be read.");
  signal?.throwIfAborted();
  const pending = transport.createTab({ browserId, url, keepOpen: true });
  const { tabId } = signal
    ? await whileActive(signal, () => pending).catch((error) => {
        // Creating a tab can finish after Stop. Release only that late tab.
        void pending
          .then((tab) => transport.closeTab(browserId, tab.tabId))
          .catch(() => undefined);
        throw error;
      })
    : await pending;
  try {
    signal?.throwIfAborted();
    assertPinned(transport, browserId);
  } catch (error) {
    await transport.closeTab(browserId, tabId).catch(() => undefined);
    throw error;
  }
  return createCompanionCdpPage({
    transport,
    browserId,
    tabId,
    signal: signal
      ? AbortSignal.any([controller.signal, signal])
      : controller.signal,
    onDetach(event) {
      if (event.tabId !== tabId) return;
      controller.abort();
      onDetach?.(event);
    },
  });
}

export function assertPinned(
  transport: CompanionTransport,
  browserId: string,
): void {
  const pin = transport.getPinnedState();
  if (!pin.connected || pin.pinnedBrowserId !== browserId)
    throw new Error("Reconnect the selected browser profile to continue.");
}
