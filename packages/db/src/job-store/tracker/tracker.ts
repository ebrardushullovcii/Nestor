import { createRowUndo } from "../shared/row-undo";

import type { JobStore } from "../shared/store";

import { createTrackerNotices } from "./notices";
import { createTrackerRows } from "./rows";
import { createTrackerSchedule } from "./schedule";
import { createTrackerStatusWrites } from "./status-writes";
import { createTrackerEventWrites } from "./event-writes";
import { createTrackerFiling } from "./filing";
import { createTrackerReplyChecks } from "./reply-checks";

/** The Applications tracker. Every list, filter and count reads an index. */
export function createTrackerStore(store: JobStore) {
  const undo = createRowUndo(store, {
    journal: "tracker_undo",
    cause: "tracker",
  });
  const { invalidateEmployerFitsForJobs, changed } =
    createTrackerNotices(store);
  const { getRow, ...rows } = createTrackerRows(store);
  const { writeStatus, settleStatusOfDeletedEvent, ...statusWrites } =
    createTrackerStatusWrites(store, {
      undo,
      invalidateEmployerFitsForJobs,
      changed,
    });
  return {
    getRow,
    ...rows,
    ...createTrackerSchedule(store),
    ...statusWrites,
    ...createTrackerEventWrites(store, {
      getRow,
      undo,
      writeStatus,
      invalidateEmployerFitsForJobs,
      changed,
      settleStatusOfDeletedEvent,
    }),
    ...createTrackerFiling(store, { undo, changed }),
    ...createTrackerReplyChecks(store, {
      undo,
      invalidateEmployerFitsForJobs,
      changed,
    }),
  };
}
