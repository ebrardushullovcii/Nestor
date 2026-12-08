import {
  DAILY_RUN_ACTION_CHANNEL,
  DAILY_RUN_CHANGED_CHANNEL,
  DAILY_RUN_GET_CHANNEL,
  DAILY_RUN_SUBSCRIBE_CHANNEL,
  DAILY_RUN_UPDATE_CHANNEL,
  DailyRunActionInputSchema,
  DailyRunStateSchema,
  UpdateDailyRunInputSchema,
} from "@nestor/contracts";
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";

import {
  getDailyRunState,
  onDailyRunStateChange,
  runDailyRunAction,
  updateDailyRun,
} from "../services/daily-run";

const subscribers = new Set<WebContents>();
let unsubscribeState: (() => void) | null = null;

function fromMainFrame(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame === event.sender.mainFrame;
}

function broadcastDailyRunState(state: unknown): void {
  const checked = DailyRunStateSchema.safeParse(state);
  if (!checked.success) return;
  for (const contents of subscribers) {
    if (contents.isDestroyed()) subscribers.delete(contents);
    else contents.send(DAILY_RUN_CHANGED_CHANNEL, checked.data);
  }
}

export function registerDailyRunRoutes(ipcMain: IpcMain): void {
  unsubscribeState?.();
  unsubscribeState = onDailyRunStateChange((state) => {
    broadcastDailyRunState(state);
  });

  ipcMain.handle(DAILY_RUN_GET_CHANNEL, (event) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    return getDailyRunState();
  });

  ipcMain.handle(DAILY_RUN_UPDATE_CHANNEL, (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    return updateDailyRun(UpdateDailyRunInputSchema.parse(input ?? {}));
  });

  ipcMain.handle(DAILY_RUN_ACTION_CHANNEL, (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    return runDailyRunAction(DailyRunActionInputSchema.parse(input ?? {}));
  });

  ipcMain.handle(DAILY_RUN_SUBSCRIBE_CHANNEL, (event) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const contents = event.sender;
    if (!subscribers.has(contents)) {
      subscribers.add(contents);
      contents.once("destroyed", () => subscribers.delete(contents));
    }
    return { ok: true as const };
  });
}
