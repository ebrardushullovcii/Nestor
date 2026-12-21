import {
  TRACKER_BOARD_SCHEDULE_CHANNEL,
  TRACKER_EXPORT_CHANNEL,
  TRACKER_REPLY_SCHEDULE_CHANNEL,
  type BoardScheduleAction,
  type ReplyCheckSchedule,
  type ReplyScheduleAction,
  TRACKER_RUN_CHANNEL,
  type TrackerCommandInput,
  type TrackerCommandName,
  type TrackerCommandOutput,
  type TrackerExportInput,
  type TrackerExportResult,
} from "@nestor/contracts";

/** The renderer's bridge to Applications: its commands and the CSV export. */
export interface DesktopTrackerBridge {
  run<K extends TrackerCommandName>(
    name: K,
    input: TrackerCommandInput<K>,
  ): Promise<TrackerCommandOutput<K>>;
  /**
   * Passing `enabled` changes this workspace's mailbox permission;
   * `reviewedThrough` stops the notice offering mailbox changes up to it.
   */
  replySchedule(choice?: ReplyScheduleAction): Promise<ReplyCheckSchedule>;
  boardSchedule(choice?: BoardScheduleAction): Promise<ReplyCheckSchedule>;
  /** Opens the save dialog and writes the filtered applications as CSV. */
  exportCsv(input: TrackerExportInput): Promise<TrackerExportResult>;
}

export function createTrackerBridge(ipc: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
}): DesktopTrackerBridge {
  return {
    run: (name, input) =>
      ipc.invoke(TRACKER_RUN_CHANNEL, { name, input }) as Promise<
        TrackerCommandOutput<typeof name>
      >,
    replySchedule: (choice) =>
      ipc.invoke(
        TRACKER_REPLY_SCHEDULE_CHANNEL,
        choice,
      ) as Promise<ReplyCheckSchedule>,
    boardSchedule: (choice) =>
      ipc.invoke(
        TRACKER_BOARD_SCHEDULE_CHANNEL,
        choice,
      ) as Promise<ReplyCheckSchedule>,
    exportCsv: (input) =>
      ipc.invoke(TRACKER_EXPORT_CHANNEL, input) as Promise<TrackerExportResult>,
  };
}
