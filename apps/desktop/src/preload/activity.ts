import {
  ACTIVITY_CHANGED_CHANNEL,
  ACTIVITY_FEED_CHANNEL,
  type ActivityFeed,
} from "@nestor/contracts";

/** The renderer's bridge to Activity's rows. */
export interface DesktopActivityBridge {
  feed(): Promise<ActivityFeed>;
  onChange(listener: () => void): () => void;
}

export function createActivityBridge(ipc: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: () => void) => void;
  removeListener: (channel: string, listener: () => void) => void;
}): DesktopActivityBridge {
  return {
    feed: () => ipc.invoke(ACTIVITY_FEED_CHANNEL) as Promise<ActivityFeed>,
    onChange(listener) {
      const changed = () => listener();
      ipc.on(ACTIVITY_CHANGED_CHANNEL, changed);
      return () => ipc.removeListener(ACTIVITY_CHANGED_CHANNEL, changed);
    },
  };
}
