import {
  DAILY_RUN_ACTION_CHANNEL,
  DAILY_RUN_CHANGED_CHANNEL,
  DAILY_RUN_GET_CHANNEL,
  DAILY_RUN_SUBSCRIBE_CHANNEL,
  DAILY_RUN_UPDATE_CHANNEL,
  type DailyRunActionInput,
  type DailyRunState,
  type DesktopDailyRunBridge,
  type UpdateDailyRunInput,
} from "@nestor/contracts";

type Listener = (event: unknown, payload: unknown) => void;

export function createDailyRunBridge(ipc: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: Listener) => void;
  removeListener: (channel: string, listener: Listener) => void;
}): DesktopDailyRunBridge {
  let subscribed: Promise<unknown> | null = null;
  const subscribe = () => {
    subscribed ??= ipc.invoke(DAILY_RUN_SUBSCRIBE_CHANNEL).catch(() => {
      subscribed = null;
    });
  };
  let handler: Listener | null = null;
  const subscribers = new Set<{
    listener: (state: DailyRunState) => void;
    active: boolean;
  }>();

  return {
    getState: () =>
      ipc.invoke(DAILY_RUN_GET_CHANNEL) as Promise<DailyRunState>,
    update: (input: UpdateDailyRunInput) =>
      ipc.invoke(DAILY_RUN_UPDATE_CHANNEL, input) as Promise<DailyRunState>,
    action: (input: DailyRunActionInput) =>
      ipc.invoke(DAILY_RUN_ACTION_CHANNEL, input) as Promise<DailyRunState>,
    onChange: (listener: (state: DailyRunState) => void) => {
      subscribe();
      if (!handler) {
        handler = (_event, payload) => {
          for (const subscriber of [...subscribers]) {
            if (subscriber.active)
              subscriber.listener(payload as DailyRunState);
          }
        };
        ipc.on(DAILY_RUN_CHANGED_CHANNEL, handler);
      }
      const subscriber = { listener, active: true };
      subscribers.add(subscriber);
      return () => {
        if (!subscriber.active) return;
        subscriber.active = false;
        subscribers.delete(subscriber);
        if (subscribers.size === 0 && handler) {
          ipc.removeListener(DAILY_RUN_CHANGED_CHANNEL, handler);
          handler = null;
        }
      };
    },
  };
}
