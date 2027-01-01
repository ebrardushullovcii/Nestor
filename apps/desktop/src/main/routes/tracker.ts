import {
  BoardScheduleActionSchema,
  TRACKER_BOARD_SCHEDULE_CHANNEL,
  TRACKER_EXPORT_CHANNEL,
  TRACKER_RUN_CHANNEL,
  TRACKER_REPLY_SCHEDULE_CHANNEL,
  ReplyCheckScheduleSchema,
  ReplyScheduleActionSchema,
  TrackerExportInputSchema,
  type TrackerCommandName,
} from "@nestor/contracts";
import {
  createReplyScheduleStore,
  createSendRecordStore,
  createTrackerStore,
} from "@nestor/db/job-store";
import {
  app,
  type WebContents,
  type IpcMain,
  type IpcMainInvokeEvent,
} from "electron";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { getJobStore } from "../services/job-store";
import {
  createTrackerCommandRunner,
  type RunTrackerCommand,
} from "../services/tracker-commands";
import { getRegisteredMainWindow } from "../setup/finished-work-notifier-instance";
import { chooseSavePath } from "../shared/save-path";
import { trackerCsv } from "./tracker-csv";

let runner: RunTrackerCommand | null = null;

/** The same commands the Applications screen uses; the Assistant calls this. */
export function runTrackerCommand<K extends TrackerCommandName>(
  name: K,
  input: unknown,
) {
  runner ??= createTrackerCommandRunner(getJobStore(), {
    exportApplications: (input) => exportTrackerCsv(input),
    checkReplies: async (input) => {
      const { checkApplicationReplies } = await import("../services/replies");
      return checkApplicationReplies({
        trigger: "manual",
        ...(input.jobIds ? { jobIds: input.jobIds } : {}),
      });
    },
    getReplyCheckStatus: async () =>
      (await import("../services/replies")).getReplyCheckStatus(),
  });
  return runner(name, input);
}

function fromMainFrame(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame === event.sender.mainFrame;
}

export function registerTrackerRoutes(ipcMain: IpcMain): void {
  ipcMain.handle(TRACKER_RUN_CHANNEL, (event, request: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { name, input } = (request ?? {}) as {
      name?: unknown;
      input?: unknown;
    };
    return runTrackerCommand(String(name) as TrackerCommandName, input);
  });

  for (const [channel, key] of [
    [TRACKER_REPLY_SCHEDULE_CHANNEL, "replySchedule"],
    [TRACKER_BOARD_SCHEDULE_CHANNEL, "boardSchedule"],
  ] as const) {
    ipcMain.handle(channel, async (event, payload: unknown) => {
      if (!fromMainFrame(event)) throw new Error("Not allowed.");
      const schema = key === "boardSchedule" ? BoardScheduleActionSchema : ReplyScheduleActionSchema;
      const choice = schema.optional().parse(payload);
      const { startJobFinderRuntime } = await import("../services/job-finder/startup/runtime");
      const schedule = (await startJobFinderRuntime())[key];
      if (choice && "reviewedThrough" in choice) {
        // Changes stay listed with Undo; only the notice stops offering them.
        if (key === "boardSchedule") {
          createReplyScheduleStore(getJobStore(), "board").reviewBoardChanges(choice.reviewedThrough);
        } else {
          createTrackerStore(getJobStore()).reviewReplyChanges(choice.reviewedThrough);
        }
      } else if (choice) schedule.setEnabled(choice.enabled);
      return ReplyCheckScheduleSchema.parse(schedule.state());
    });
  }

  // Exports what the list shows, as CSV a spreadsheet opens.
  ipcMain.handle(TRACKER_EXPORT_CHANNEL, async (event, payload: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    return exportTrackerCsv(payload, event.sender);
  });
}

export async function exportTrackerCsv(
  payload: unknown,
  sender: WebContents | null = getRegisteredMainWindow()?.webContents ?? null,
) {
  const filter = TrackerExportInputSchema.parse(payload);
  const target = await chooseSavePath(
    sender,
    path.join(app.getPath("documents"), "Applications.csv"),
    { name: "CSV", extension: "csv", title: "Export applications" },
  );
  if (!target) return { outputPath: null, rows: 0 };
  const store = getJobStore();
  const rows = [...createTrackerStore(store).each(filter)];
  // What was true when each was sent and how far it got, beside where it
  // stands now.
  const sent = createSendRecordStore(store).forJobs(rows.map((row) => row.id));
  await writeFile(target, trackerCsv(rows, sent), "utf8");
  return { outputPath: target, rows: rows.length };
}
