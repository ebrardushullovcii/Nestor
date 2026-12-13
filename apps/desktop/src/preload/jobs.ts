import {
  JOBS_CHANGED_CHANNEL,
  JOBS_RUN_CHANNEL,
  JOBS_SEARCH_PALETTE_CHANNEL,
  JOBS_SEARCH_STATUS_CHANNEL,
  JOBS_SUBSCRIBE_CHANNEL,
  type DesktopJobsBridge,
  type JobChange,
  type JobCommandOutput,
  type JobSearchStatus,
  type PaletteJobMatch,
} from "@nestor/contracts";

type Listener = (event: unknown, payload: unknown) => void;

/**
 * The renderer's bridge to the job commands. Main registers these channels
 * at startup, so unlike the older job-finder channels they never wait for
 * the workspace service.
 */
export function createJobsBridge(ipc: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: Listener) => void;
  removeListener: (channel: string, listener: Listener) => void;
}): DesktopJobsBridge {
  let subscribed: Promise<unknown> | null = null;
  const subscribe = () => {
    subscribed ??= ipc.invoke(JOBS_SUBSCRIBE_CHANNEL).catch(() => {
      subscribed = null;
    });
  };
  interface ChannelSubscription {
    handler: Listener;
    subscribers: Set<{ listener: (value: unknown) => void; active: boolean }>;
  }
  const channels = new Map<string, ChannelSubscription>();
  // Main checks what it sends; the bridge multiplexes all renderer subscribers
  // through one underlying IPC listener per channel so Electron's EventEmitter
  // never hits MaxListenersExceededWarning when many views subscribe at once.
  const listen = <T>(channel: string, listener: (value: T) => void) => {
    subscribe();
    let entry = channels.get(channel);
    if (!entry) {
      const subscribers = new Set<{
        listener: (value: unknown) => void;
        active: boolean;
      }>();
      const handler: Listener = (_event, payload) => {
        for (const subscriber of [...subscribers]) {
          if (subscriber.active) subscriber.listener(payload);
        }
      };
      entry = { handler, subscribers };
      channels.set(channel, entry);
      ipc.on(channel, handler);
    }
    const subscriber = {
      listener: listener as (value: unknown) => void,
      active: true,
    };
    entry.subscribers.add(subscriber);
    return () => {
      if (!subscriber.active) return;
      subscriber.active = false;
      const current = channels.get(channel);
      if (!current) return;
      current.subscribers.delete(subscriber);
      if (current.subscribers.size === 0) {
        channels.delete(channel);
        ipc.removeListener(channel, current.handler);
      }
    };
  };
  return {
    run: (name, input) =>
      ipc.invoke(JOBS_RUN_CHANNEL, { name, input }) as Promise<
        JobCommandOutput<typeof name>
      >,
    searchPalette: (input) =>
      ipc.invoke(JOBS_SEARCH_PALETTE_CHANNEL, input) as Promise<
        PaletteJobMatch[]
      >,
    onChange: (listener) => listen<JobChange>(JOBS_CHANGED_CHANNEL, listener),
    onSearchStatus: (listener) =>
      listen<JobSearchStatus>(JOBS_SEARCH_STATUS_CHANNEL, listener),
  };
}
