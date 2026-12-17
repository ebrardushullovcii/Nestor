import type { CompanionTab } from "./companion-tab";

/**
 * Page.captureScreenshot can wait indefinitely for a hidden Chrome surface
 * to be presented, blocking every later command on that tab. Request one
 * compositor frame instead. No acknowledgement is sent, so Chrome cannot
 * start a second frame before we stop the stream.
 */
export async function readCompositorFrame(tab: CompanionTab): Promise<string> {
  tab.check();
  const { transport, browserId, tabId } = tab.options;
  let receive!: (data: string | null) => void;
  const frame = new Promise<string | null>((resolve) => {
    receive = resolve;
  });
  const off = transport.onCdpEvent(browserId, tabId, (event) => {
    if (
      event.tabId === tabId &&
      !event.sessionId &&
      event.method === "Page.screencastFrame" &&
      typeof event.params.data === "string"
    )
      receive(event.params.data);
  });
  // The frame is an event, outside the relay's ordinary RPC timeout.
  const signal = AbortSignal.any([
    tab.detachSignal,
    ...(tab.signal ? [tab.signal] : []),
    AbortSignal.timeout(30_000),
  ]);
  const cancel = () => receive(null);
  signal.addEventListener("abort", cancel, { once: true });
  let started = false;
  try {
    await transport.sendCdp(browserId, tabId, "Page.startScreencast", {
      format: "png",
      maxFramesInFlight: 1,
    });
    started = true;
    const data = await frame;
    tab.check();
    signal.throwIfAborted();
    if (!data) throw new Error("Chrome returned an empty page image.");
    return data;
  } finally {
    signal.removeEventListener("abort", cancel);
    off();
    // Stop even when Apply was cancelled during the read. Never touch a
    // different debugger session after a detach or a rejected start.
    if (started && !tab.isDetached)
      await transport.sendCdp(browserId, tabId, "Page.stopScreencast", {});
  }
}
