import type {
  ReplyCheckOutcome,
  ReplyCheckPossibleMatch,
  ReplyCheckState,
  TrackerEventAtPrecision,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import { parseTimestamp } from "./reply-times";

const DEFAULT_REPLY_CHECK_STATE: ReplyCheckState = {
  status: "idle",
  startedAt: null,
  finishedAt: null,
  checkedApplications: 0,
  updatedApplications: 0,
  addedEvents: 0,
  updatedEvents: 0,
  ambiguousCount: 0,
  undoId: null,
  availability: null,
  summary: null,
  error: null,
};

type StoredReplyCheckRow = {
  status: ReplyCheckState["status"];
  started_at: number | null;
  finished_at: number | null;
  checked_applications: number;
  updated_applications: number;
  added_events: number;
  updated_events: number;
  ambiguous_count: number;
  undo_id: number | null;
  availability: ReplyCheckState["availability"];
  summary: string | null;
  error: string | null;
};

function possibleMatches(store: JobStore): ReplyCheckPossibleMatch[] {
  const rows = store
    .sql(
      `SELECT a.id, a.outcome, a.title AS reply_title, a.summary, a.at,
            a.at_precision, a.due_at, a.place, a.keep_current_status, a.recorded_at,
            j.id AS jobId, j.title, j.company
     FROM tracker_reply_ambiguous a
     JOIN tracker_reply_candidates c ON c.message_index = a.id
     JOIN jobs j ON j.id = c.job_id
     ORDER BY a.id, j.id`,
    )
    .all() as Array<{
    id: number;
    outcome: ReplyCheckOutcome | null;
    reply_title: string | null;
    summary: string | null;
    at: number | null;
    at_precision: TrackerEventAtPrecision | null;
    due_at: number | null;
    place: string | null;
    keep_current_status: number;
    recorded_at: number;
    jobId: number;
    title: string;
    company: string;
  }>;
  const groups = new Map<number, ReplyCheckPossibleMatch>();
  for (const {
    id,
    outcome,
    reply_title,
    summary,
    at,
    at_precision,
    due_at,
    place,
    keep_current_status,
    recorded_at,
    ...role
  } of rows) {
    const group = groups.get(id) ?? {
      id,
      outcome,
      title: reply_title,
      summary,
      occurredAt: at !== null && at_precision !== "unknown" ? toIso(at) : null,
      ...(at !== null && at_precision === "day"
        ? { occurredAtPrecision: "day" as const }
        : {}),
      dueAt: due_at === null ? null : toIso(due_at),
      place,
      ...(keep_current_status === 1 ? { keepCurrentStatus: true } : {}),
      foundAt: toIso(recorded_at),
      roles: [],
    };
    group.roles.push(role);
    groups.set(id, group);
  }
  return [...groups.values()];
}

function changesToReview(store: JobStore) {
  return store
    .sql(
      `SELECT COUNT(*) AS count, COALESCE(MAX(undo_id), 0) AS through
     FROM tracker_reply_changes
     WHERE source = 'mailbox' AND undo_id > COALESCE(
       (SELECT reviewed_through FROM tracker_reply_checks WHERE id = 1), 0)`,
    )
    .get() as { count: number; through: number };
}

export function readReplyCheckState(store: JobStore): ReplyCheckState {
  const row = store
    .sql("SELECT * FROM tracker_reply_checks WHERE id = 1")
    .get() as StoredReplyCheckRow | undefined;
  // Counts belong to this attempt. Unattributed replies and unreviewed
  // changes stay until the person settles them, whatever later checks find.
  const matches = possibleMatches(store);
  const review = changesToReview(store);
  const kept = {
    ...(matches.length ? { possibleMatches: matches } : {}),
    ...(review.count ? { changesToReview: review } : {}),
  };
  if (!row) return { ...DEFAULT_REPLY_CHECK_STATE, ...kept };
  return {
    status: row.status,
    startedAt: row.started_at === null ? null : toIso(row.started_at),
    finishedAt: row.finished_at === null ? null : toIso(row.finished_at),
    checkedApplications: row.checked_applications,
    updatedApplications: row.updated_applications,
    addedEvents: row.added_events,
    updatedEvents: row.updated_events,
    ambiguousCount: row.ambiguous_count,
    ...kept,
    undoId:
      row.undo_id !== null &&
      store
        .sql("SELECT 1 FROM tracker_reply_changes WHERE undo_id = ? LIMIT 1")
        .get(row.undo_id)
        ? row.undo_id
        : null,
    availability: row.availability,
    summary: row.summary,
    error: row.error,
  };
}

export function saveReplyCheckState(
  store: JobStore,
  state: ReplyCheckState,
): ReplyCheckState {
  store.transaction(() => {
    store
      .sql(
        `INSERT INTO tracker_reply_checks (
           id, status, started_at, finished_at, checked_applications,
           updated_applications, added_events, updated_events, ambiguous_count,
           undo_id, availability, summary, error
         ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           status = excluded.status,
           started_at = excluded.started_at,
           finished_at = excluded.finished_at,
           checked_applications = excluded.checked_applications,
           updated_applications = excluded.updated_applications,
           added_events = excluded.added_events,
           updated_events = excluded.updated_events,
           ambiguous_count = excluded.ambiguous_count,
           undo_id = excluded.undo_id,
           availability = excluded.availability,
           summary = excluded.summary,
           error = excluded.error`,
      )
      .run(
        state.status,
        parseTimestamp(state.startedAt),
        parseTimestamp(state.finishedAt),
        state.checkedApplications,
        state.updatedApplications,
        state.addedEvents,
        state.updatedEvents,
        state.ambiguousCount,
        state.undoId,
        state.availability,
        state.summary,
        state.error,
      );
    store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  });
  return readReplyCheckState(store);
}

/** Marks mailbox changes through an undo id reviewed; Undo stays available. */
export function reviewReplyChanges(
  store: JobStore,
  through: number,
): ReplyCheckState {
  store.transaction(() => {
    store
      .sql(
        `INSERT INTO tracker_reply_checks (id, status) VALUES (1, 'idle')
       ON CONFLICT (id) DO NOTHING`,
      )
      .run();
    store
      .sql(
        "UPDATE tracker_reply_checks SET reviewed_through = MAX(reviewed_through, ?) WHERE id = 1",
      )
      .run(through);
    store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  });
  return readReplyCheckState(store);
}
