import type { CompanionTransport } from "./companion-transport";

/** Only follow the opener graph of this task. Unrelated Chrome tabs are never enumerated. */
export function trackPopups(
  transport: CompanionTransport,
  browserId: string,
  belongsToTask: (id: number) => boolean,
) {
  const opened = new Map<
    number,
    { index: number; url: string; off: () => void }
  >();
  let nextIndex = 0;
  function forget(tabId: number) {
    opened.get(tabId)?.off();
    opened.delete(tabId);
  }
  const unsubscribe = transport.onPopup?.(browserId, (opener, tabId, url) => {
    if (!belongsToTask(opener) && !opened.has(opener)) return;
    if (opened.has(tabId) || belongsToTask(tabId)) return;
    const off = transport.onTabDetached(browserId, tabId, () => forget(tabId));
    opened.set(tabId, { index: nextIndex++, url, off });
  });
  async function closePending() {
    await Promise.all(
      [...opened.keys()].map(async (tabId) => {
        forget(tabId);
        await transport.closeTab(browserId, tabId).catch(() => undefined);
      }),
    );
  }
  return {
    async list() {
      if (!opened.size) return [];
      const details = await transport
        .tabPages?.(browserId, [...opened.keys()])
        .catch(() => undefined);
      return [...opened].map(([id, { index, url }]) => ({
        index,
        url: details?.[id]?.url || url,
        title: details?.[id]?.title ?? "",
      }));
    },
    claim(index: number) {
      for (const [tabId, popup] of opened) {
        if (popup.index !== index) continue;
        forget(tabId);
        return tabId;
      }
      throw new Error("That tab is no longer open.");
    },
    closePending,
    async dispose(close: boolean) {
      unsubscribe?.();
      if (close) await closePending();
      else for (const tabId of opened.keys()) forget(tabId);
    },
  };
}
