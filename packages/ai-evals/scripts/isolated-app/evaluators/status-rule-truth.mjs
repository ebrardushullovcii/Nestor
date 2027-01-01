// One status on every screen, checked from outside the product.
//
// The product works out where an application stands in one place
// (packages/db/src/job-store/status/status.ts). This file never reads that rule and
// never copies its SQL: a copy would agree with a wrong definition. It holds
// the answers each screen gave against each other, by job id, and against
// two things the product does not own: what the seed says it made, and the
// plain stored facts the decision defines a lane by.
//
// Offline QA sensor only, never a runtime product veto (ADR 0079).
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/** The filter each unsent lane is listed under in Applications. */
export const FILTER_OF_LANE = {
  working: "applying",
  ready: "ready",
  needs_you: "needs_you",
  unconfirmed: "unconfirmed",
  awaiting_approval: "awaiting_approval",
  parked: "parked",
  not_sent: "not_sent",
};

export const SENT_STAGES = [
  "applied",
  "replied",
  "assessment",
  "interview",
  "offer",
  "rejected",
  "withdrawn",
  "no_reply",
];
const CLOSED_STAGES = new Set(["rejected", "withdrawn", "no_reply"]);

/**
 * What Home words as "Apply is working on N": only what is running or what
 * Apply's worker can take. An application waiting for its resume, AI access
 * or a restart says so and is never counted as work.
 */
const UNDER_WAY_REASONS = new Set([
  "filling",
  "sending",
  "queued",
  "checking_send",
  "email_code",
]);
/** In the working lane, but waiting on the resume writer: never Apply's work. */
const WAITS_FOR_ITS_RESUME = "writing_resume";

const sortedIds = (ids) =>
  [...new Set((ids ?? []).map(Number))].sort((a, b) => a - b);
const sameIds = (left, right) => {
  const a = sortedIds(left);
  const b = sortedIds(right);
  return a.length === b.length && a.every((id, index) => id === b[index]);
};
const firstIds = (ids, limit = 12) => sortedIds(ids).slice(0, limit);
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * The stored facts of every job with an application, read without any rule:
 * what a lane is defined by, and a fingerprint that tells whether a row is
 * still as the seed made it. Read-only; works on a synthetic workspace and
 * on a clone of a real profile alike.
 */
export function readStatusFacts(sqlitePath) {
  if (!sqlitePath || !existsSync(sqlitePath)) return null;
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const hasTable = (name) =>
      Boolean(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
          .get(name),
      );
    if (!hasTable("tracker") || !hasTable("jobs")) return null;
    const hasApplications = hasTable("applications");
    const hasLinks =
      hasApplications && hasTable("application_needs_you") && hasTable("needs_you");
    const hasResumes = hasTable("resumes");
    const hasLedger = hasTable("send_outcomes");
    const items = (parked) =>
      hasLinks
        ? `(SELECT COUNT(*) FROM application_needs_you n JOIN needs_you nt ON nt.id = n.task_id
            WHERE n.application_id = a.id AND n.attempt = a.attempt AND nt.resolved_at IS NULL
              AND nt.parked_at IS ${parked ? "NOT NULL" : "NULL"})`
        : "0";
    const rows = db
      .prepare(
        `SELECT t.job_id AS jobId, t.status AS trackerStatus,
           t.archived_at IS NOT NULL AS archived, j.stage, j.hide_owner AS hideOwner,
           ${
             hasApplications
               ? `a.id AS applicationId, a.state, a.disposition, a.posting_closed AS postingClosed,
           a.attempt, a.updated_at AS updatedAt, a.submitted_at IS NOT NULL AS submitted,
           ${items(false)} AS openItems, ${items(true)} AS parkedItems,`
               : `NULL AS applicationId, NULL AS state, NULL AS disposition, 0 AS postingClosed,
           NULL AS attempt, NULL AS updatedAt, 0 AS submitted, 0 AS openItems, 0 AS parkedItems,`
           }
           ${
             hasResumes
               ? `(SELECT r.level || ':' || r.state || ':' || (r.approved_at IS NOT NULL)
              FROM resumes r WHERE r.job_id = t.job_id)`
               : "NULL"
           } AS resume,
           ${
             hasLedger
               ? `(SELECT COUNT(*) FROM send_outcomes o
              WHERE o.job_id = CAST(t.job_id AS TEXT) AND json_valid(o.value)
                AND json_extract(o.value, '$.outcome') = 'submitted')`
               : "0"
           } AS ledgerConfirmed
         FROM tracker t JOIN jobs j ON j.id = t.job_id
         ${hasApplications ? "LEFT JOIN applications a ON a.job_id = t.job_id" : ""}
         ORDER BY t.job_id`,
      )
      .all();
    return rows.map((row) => ({
      jobId: Number(row.jobId),
      applicationId: row.applicationId === null ? null : Number(row.applicationId),
      trackerStatus: row.trackerStatus,
      archived: row.archived === 1,
      stage: row.stage,
      hideOwner: row.hideOwner,
      state: row.state,
      disposition: row.disposition,
      postingClosed: row.postingClosed === 1,
      attempt: row.attempt,
      updatedAt: row.updatedAt,
      submitted: row.submitted === 1,
      openItems: Number(row.openItems),
      parkedItems: Number(row.parkedItems),
      resume: row.resume,
      // The send ledger holds a confirmation for this job, whatever the row says.
      ledgerConfirmed: Number(row.ledgerConfirmed) > 0,
    }));
  } finally {
    db.close();
  }
}

/** Everything about a row that can move it between lanes, as one string. */
export function statusFingerprint(fact) {
  return JSON.stringify([
    fact.trackerStatus,
    fact.archived,
    fact.stage,
    fact.hideOwner,
    fact.state,
    fact.disposition,
    fact.postingClosed,
    fact.attempt,
    fact.updatedAt,
    fact.submitted,
    fact.openItems,
    fact.parkedItems,
    fact.resume,
    Boolean(fact.ledgerConfirmed),
  ]);
}

/**
 * The seed's own expectations that still apply: a job the run has since
 * changed (queued, answered, archived, approved) is left out, so the check
 * never holds the app to a state the run itself moved on from.
 */
export function untouchedExpectations(expectations, seededFacts, currentFacts) {
  if (!Array.isArray(expectations) || !seededFacts || !currentFacts) return [];
  const seeded = new Map(seededFacts.map((fact) => [fact.jobId, statusFingerprint(fact)]));
  const current = new Map(currentFacts.map((fact) => [fact.jobId, statusFingerprint(fact)]));
  return expectations.filter(
    (expected) =>
      seeded.has(expected.jobId) && seeded.get(expected.jobId) === current.get(expected.jobId),
  );
}

/**
 * Holds every screen's answer for every application against the others.
 *
 * `snapshot` is plain data the gate collected:
 * - `applications`: Applications' own rows, active and archived
 *   (`jobId, lane, reason, live, archived, status, work`).
 * - `chips`: `{ counts, ids }` by filter, `archivedIds`, `archivedCount`,
 *   `unconfirmedFilterIds`, and `dom` (the chip counts on screen, by group).
 * - `home`: `{ lanes, reasons, sentInAll, applyUnderWayDisplayed,
 *   unconfirmedStepCount, opened }` (`opened`: the rows the unconfirmed step
 *   opened when clicked).
 * - `needsYou`: `{ applicationActions, readyIds, unconfirmedIds, waitingIds,
 *   blocked }`.
 * - `shortlisted`, `activity`, `details`, `palette`: `{ jobId, lane, reason }`
 *   rows each screen's reader gave.
 * - `sidebar`: `{ sent }`.
 * - `shortlistPanes`: `{ jobId, row, pane }`, the words a Shortlisted job's
 *   row and its opened pane show.
 * - `facts`: `readStatusFacts`. `expected`: `untouchedExpectations`.
 */
export function evaluateStatusRuleTruth(snapshot = {}) {
  const issues = [];
  const checked = [];
  const problem = (kind, detail = {}) => issues.push({ kind, rule: "D3/T2", ...detail });

  const applications = Array.isArray(snapshot.applications) ? snapshot.applications : null;
  if (!applications) {
    problem("missing_observation:applications");
    return { ok: false, issues, checked };
  }
  const byJob = new Map(applications.map((row) => [Number(row.jobId), row]));
  const active = applications.filter((row) => !row.archived);
  const archived = applications.filter((row) => row.archived);

  // 1) Each job is in exactly one place: its lane's filter until it is sent,
  //    its hiring stage after, the Archived view once archived.
  const chips = snapshot.chips;
  if (chips?.ids && chips?.counts) {
    checked.push("each_application_in_one_place");
    const seen = new Map();
    for (const [filter, ids] of Object.entries(chips.ids)) {
      if (isNumber(chips.counts[filter]) && chips.counts[filter] !== ids.length)
        problem("chip_count_vs_rows", {
          filter,
          count: chips.counts[filter],
          rows: ids.length,
        });
      for (const id of ids) {
        if (seen.has(id))
          problem("application_in_two_places", { jobId: id, places: [seen.get(id), filter] });
        seen.set(id, filter);
        const row = byJob.get(id);
        const home = row
          ? row.lane === "sent"
            ? row.status
            : FILTER_OF_LANE[row.lane]
          : undefined;
        if (!row || row.archived || home !== filter)
          problem("application_under_wrong_filter", {
            jobId: id,
            filter,
            lane: row?.lane ?? null,
            archived: row?.archived ?? null,
          });
      }
    }
    const missing = active.filter((row) => !seen.has(Number(row.jobId)));
    if (missing.length)
      problem("application_in_no_place", { jobIds: firstIds(missing.map((row) => row.jobId)) });
    if (Array.isArray(chips.archivedIds)) {
      if (!sameIds(chips.archivedIds, archived.map((row) => row.jobId)))
        problem("archived_view_vs_archived_rows", {
          view: chips.archivedIds.length,
          rows: archived.length,
        });
      const leaked = chips.archivedIds.filter((id) => seen.has(id));
      if (leaked.length) problem("archived_application_still_listed", { jobIds: firstIds(leaked) });
      if (isNumber(chips.archivedCount) && chips.archivedCount !== chips.archivedIds.length)
        problem("archived_count_vs_rows", {
          count: chips.archivedCount,
          rows: chips.archivedIds.length,
        });
    }
    if (chips.dom) {
      checked.push("chips_on_screen_match_their_rows");
      for (const [group, shown] of Object.entries(chips.dom)) {
        if (!isNumber(shown.count) || !Array.isArray(shown.filters)) continue;
        const rows = shown.filters.reduce(
          (sum, filter) => sum + (chips.ids[filter]?.length ?? 0),
          0,
        );
        if (shown.count !== rows)
          problem("chip_on_screen_vs_rows", { group, shown: shown.count, rows });
      }
    }
  }

  // 2) The same job reads the same on every screen.
  const sources = {
    applications,
    details: snapshot.details,
    shortlisted: snapshot.shortlisted,
    activity: snapshot.activity,
    palette: snapshot.palette,
  };
  checked.push("same_status_on_every_screen");
  const compared = {};
  for (const [name, rows] of Object.entries(sources)) {
    if (name === "applications" || !Array.isArray(rows)) continue;
    compared[name] = 0;
    for (const row of rows) {
      const truth = byJob.get(Number(row.jobId));
      // The palette and Shortlisted speak only of applications in play.
      if (!truth) {
        problem("status_for_unlisted_application", { screen: name, jobId: row.jobId });
        continue;
      }
      compared[name] += 1;
      if (row.reason !== undefined && row.reason !== null && row.reason !== truth.reason)
        problem("status_differs_between_screens", {
          screen: name,
          jobId: row.jobId,
          says: row.reason,
          applicationsSays: truth.reason,
        });
      if (row.lane !== undefined && row.lane !== null && row.lane !== truth.lane)
        problem("lane_differs_between_screens", {
          screen: name,
          jobId: row.jobId,
          says: row.lane,
          applicationsSays: truth.lane,
        });
    }
  }

  // 3) Every number opens exactly the rows it counted.
  const idsInLane = (lane) => active.filter((row) => row.lane === lane).map((row) => row.jobId);
  const home = snapshot.home;
  if (home?.lanes) {
    checked.push("home_counts_open_their_rows");
    for (const [lane, count] of Object.entries(home.lanes)) {
      const rows = idsInLane(lane).length;
      if (count !== rows) problem("home_count_vs_rows", { lane, count, rows });
    }
    const sentRows = applications.filter((row) => row.lane === "sent").length;
    if (isNumber(home.sentInAll) && home.sentInAll !== sentRows)
      problem("sent_in_all_vs_rows", { count: home.sentInAll, rows: sentRows });
    if (isNumber(snapshot.sidebar?.sent) && isNumber(home.sentInAll)) {
      checked.push("sidebar_sent_is_home_sent");
      if (snapshot.sidebar.sent !== home.sentInAll)
        problem("sidebar_sent_vs_home_sent", {
          sidebar: snapshot.sidebar.sent,
          home: home.sentInAll,
        });
    }
    const unconfirmed = idsInLane("unconfirmed");
    if (unconfirmed.length > 0 && home.unconfirmedStepCount === null)
      problem("missing_observation:home_unconfirmed_step", { expected: unconfirmed.length });
    if (isNumber(home.unconfirmedStepCount) && home.unconfirmedStepCount !== unconfirmed.length)
      problem("home_unconfirmed_step_vs_rows", {
        shown: home.unconfirmedStepCount,
        rows: unconfirmed.length,
      });
    if (Array.isArray(chips?.unconfirmedFilterIds)) {
      checked.push("unconfirmed_count_opens_its_rows");
      if (!sameIds(chips.unconfirmedFilterIds, unconfirmed))
        problem("unconfirmed_filter_vs_lane", {
          filter: firstIds(chips.unconfirmedFilterIds),
          lane: firstIds(unconfirmed),
        });
    }
    if (home.opened) {
      checked.push("clicking_the_count_opens_its_rows");
      const shown = sortedIds(home.opened.rowIds);
      const want = new Set(sortedIds(unconfirmed));
      const strays = shown.filter((id) => !want.has(id));
      if (home.opened.activity !== "unconfirmed")
        problem("home_unconfirmed_step_opened_another_list", { opened: home.opened.activity });
      if (strays.length) problem("opened_list_has_other_rows", { jobIds: firstIds(strays) });
      if (isNumber(home.opened.total) && home.opened.total !== unconfirmed.length)
        problem("opened_list_total_vs_count", {
          total: home.opened.total,
          count: unconfirmed.length,
        });
      // A short list is on screen whole: every row must be there.
      if (unconfirmed.length > 0 && unconfirmed.length <= 6 && !sameIds(shown, unconfirmed))
        problem("opened_list_rows_vs_count", { shown, expected: sortedIds(unconfirmed) });
    }
  }

  // 4) Needs you holds only live applications, and counts what it lists.
  const needsYou = snapshot.needsYou;
  if (needsYou) {
    checked.push("needs_you_holds_only_live_applications");
    const ready = idsInLane("ready");
    const unconfirmed = idsInLane("unconfirmed");
    if (Array.isArray(needsYou.readyIds) && !sameIds(needsYou.readyIds, ready))
      problem("needs_you_ready_list_vs_lane", {
        list: firstIds(needsYou.readyIds),
        lane: firstIds(ready),
      });
    if (Array.isArray(needsYou.unconfirmedIds) && !sameIds(needsYou.unconfirmedIds, unconfirmed))
      problem("needs_you_unconfirmed_list_vs_lane", {
        list: firstIds(needsYou.unconfirmedIds),
        lane: firstIds(unconfirmed),
      });
    if (
      isNumber(needsYou.applicationActions) &&
      needsYou.applicationActions !== ready.length + unconfirmed.length
    )
      problem("needs_you_actions_vs_lists", {
        count: needsYou.applicationActions,
        rows: ready.length + unconfirmed.length,
      });
    const listed = [
      ...(needsYou.readyIds ?? []),
      ...(needsYou.unconfirmedIds ?? []),
      ...(needsYou.waitingIds ?? []),
    ];
    const notLive = listed.filter((id) => byJob.get(Number(id))?.live !== true);
    if (notLive.length)
      problem("needs_you_holds_application_that_is_not_live", { jobIds: firstIds(notLive) });
    if (Array.isArray(needsYou.waitingIds)) {
      const notWaiting = needsYou.waitingIds.filter((id) => {
        const lane = byJob.get(Number(id))?.lane;
        return lane !== "needs_you" && lane !== "parked";
      });
      if (notWaiting.length)
        problem("needs_you_card_holds_application_not_waiting", {
          jobIds: firstIds(notWaiting),
        });
      // Every application paused on the person is behind some card: nobody
      // is sent to Needs you to find nothing there.
      const behindCards = new Set(sortedIds(needsYou.waitingIds));
      const unreachable = idsInLane("needs_you").filter(
        (id) => !behindCards.has(Number(id)),
      );
      if (unreachable.length)
        problem("waiting_application_behind_no_card", { jobIds: firstIds(unreachable) });
    }
  }

  // 5) Home says "Apply is working" only while Activity shows that work.
  if (snapshot.activity && home?.reasons) {
    checked.push("home_apply_working_matches_activity");
    const working = idsInLane("working");
    const reasonOf = (id) => byJob.get(Number(id))?.reason;
    const underWay = working.filter((id) => UNDER_WAY_REASONS.has(reasonOf(id)));
    // Apply's work in Activity: the working lane, without the applications
    // that wait for a resume (the resume's own row shows that work).
    const applyWork = working.filter((id) => reasonOf(id) !== WAITS_FOR_ITS_RESUME);
    const activityWorking = snapshot.activity.filter((row) => row.lane === "working");
    const activityTotal = activityWorking.length + (snapshot.activityMoreQueued ?? 0);
    if (activityTotal !== applyWork.length)
      problem("activity_work_vs_working_lane", {
        activity: activityTotal,
        lane: applyWork.length,
      });
    const strays = activityWorking.filter(
      (row) => byJob.get(Number(row.jobId))?.lane !== "working",
    );
    if (strays.length)
      problem("activity_shows_work_that_is_not_working", {
        jobIds: firstIds(strays.map((row) => row.jobId)),
      });
    const resumeWaits = activityWorking.filter(
      (row) => reasonOf(row.jobId) === WAITS_FOR_ITS_RESUME,
    );
    if (resumeWaits.length)
      problem("activity_lists_a_resume_wait_as_apply_work", {
        jobIds: firstIds(resumeWaits.map((row) => row.jobId)),
      });
    if (isNumber(home.applyUnderWayDisplayed)) {
      if (home.applyUnderWayDisplayed !== underWay.length)
        problem(
          home.applyUnderWayDisplayed > 0 && activityTotal === 0
            ? "home_says_apply_is_working_with_no_work_in_activity"
            : "home_apply_working_vs_rows",
          { shown: home.applyUnderWayDisplayed, rows: underWay.length, activity: activityTotal },
        );
    } else if (underWay.length > 0 && home.applyUnderWayDisplayed === null) {
      problem("missing_observation:home_apply_working", { expected: underWay.length });
    }
  }

  // 6) What a lane means, held against the plain stored facts.
  if (Array.isArray(snapshot.facts)) {
    checked.push("lanes_match_stored_facts");
    const facts = new Map(snapshot.facts.map((fact) => [fact.jobId, fact]));
    for (const row of applications) {
      const fact = facts.get(Number(row.jobId));
      if (!fact) continue;
      const wrong = (kind) => problem(kind, { jobId: row.jobId, lane: row.lane, reason: row.reason });
      const sentByFact = fact.submitted || fact.state === "submitted" || SENT_STAGES.includes(fact.trackerStatus);
      if (row.archived !== fact.archived) wrong("archived_flag_vs_stored_fact");
      // The person's own stage wins: a stage set by hand is sent whatever
      // Apply recorded. So is a send the ledger holds as confirmed, whatever
      // the row still says; without any of these, nothing is sent.
      const sentByRow = SENT_STAGES.includes(fact.trackerStatus) || fact.state === "submitted";
      if (row.lane === "sent" ? !sentByRow && !fact.ledgerConfirmed : sentByRow)
        wrong("sent_lane_vs_stored_fact");
      if (row.lane !== "sent" && sentByFact && fact.state === "submitted")
        wrong("confirmed_send_not_shown_as_sent");
      if (row.live && (row.archived || row.lane === "sent" || row.lane === "not_sent"))
        wrong("live_application_is_archived_sent_or_ended");
      if (row.live !== (!row.archived && row.lane !== "sent" && row.lane !== "not_sent"))
        wrong("live_flag_vs_lane");
      if (row.lane === "ready" && fact.state !== "ready") wrong("ready_lane_without_filled_form");
      if (row.lane === "unconfirmed" && fact.state !== "uncertain")
        wrong("unconfirmed_lane_without_open_send");
      if (row.lane === "parked" && fact.parkedItems === 0) wrong("parked_lane_without_parked_item");
      if (row.lane === "needs_you" && fact.openItems === 0)
        wrong("needs_you_lane_with_nothing_open");
      // Counted as Apply's work while its resume is still being written.
      if (
        UNDER_WAY_REASONS.has(row.reason) &&
        fact.state === "queued" &&
        /:writing:/u.test(String(fact.resume ?? ""))
      )
        wrong("work_counted_while_its_resume_is_written");
      // An unsettled send stays the person's to settle even after its
      // posting closed. Anything else on a closed posting has ended.
      const closed = fact.postingClosed || fact.hideOwner === "closed_listing";
      if (closed && row.live && fact.state !== "uncertain")
        wrong("live_application_on_closed_posting");
      if (fact.state === "stopped" && row.lane !== "not_sent" && row.lane !== "sent")
        wrong("stopped_application_not_ended");
    }
  }

  // 7) The seed's own word for what it made.
  if (Array.isArray(snapshot.expected)) {
    checked.push("seeded_applications_are_where_the_seed_put_them");
    let comparedExpectations = 0;
    for (const expected of snapshot.expected) {
      const row = byJob.get(Number(expected.jobId));
      if (!row) {
        problem("seeded_application_missing", { jobId: expected.jobId, expected: expected.lane });
        continue;
      }
      comparedExpectations += 1;
      if (row.lane !== expected.lane || Boolean(row.archived) !== Boolean(expected.archived))
        problem("seeded_application_in_another_lane", {
          jobId: expected.jobId,
          expected: expected.lane,
          expectedArchived: Boolean(expected.archived),
          lane: row.lane,
          reason: row.reason,
          archived: Boolean(row.archived),
        });
    }
    if (snapshot.expectedTotal > 0 && comparedExpectations === 0)
      problem("no_seeded_application_left_to_compare", { seeded: snapshot.expectedTotal });
    compared.seed = comparedExpectations;
  }

  // 8) A Shortlisted job reads the same in its row and in its own pane.
  if (Array.isArray(snapshot.shortlistPanes)) {
    checked.push("shortlisted_rows_match_their_panes");
    for (const { jobId, row, pane } of snapshot.shortlistPanes) {
      if (!row || !pane) problem("shortlisted_job_not_readable", { jobId, row, pane });
      else if (row !== pane) problem("shortlisted_row_vs_pane", { jobId, row, pane });
    }
    compared.shortlistPanes = snapshot.shortlistPanes.length;
  }

  return { ok: issues.length === 0, issues, checked, compared };
}

/**
 * What "archive everything" must do, from the statuses before it: take
 * exactly the applications that ended without sending, or closed at a hiring
 * stage, and leave every other one where it was.
 */
export function evaluateArchiveEverything({ before, archivedNow, after, restored }) {
  const issues = [];
  const problem = (kind, detail = {}) => issues.push({ kind, rule: "D3/T2", ...detail });
  const beforeByJob = new Map(before.map((row) => [Number(row.jobId), row]));
  const shouldGo = before.filter(
    (row) =>
      !row.archived &&
      ((row.lane === "not_sent" && row.work !== "queued") ||
        (row.lane === "sent" && CLOSED_STAGES.has(row.status))),
  );
  const went = after.filter((row) => row.archived && !beforeByJob.get(Number(row.jobId))?.archived);
  if (!sameIds(went.map((row) => row.jobId), shouldGo.map((row) => row.jobId))) {
    const wanted = new Set(sortedIds(shouldGo.map((row) => row.jobId)));
    const got = new Set(sortedIds(went.map((row) => row.jobId)));
    problem("archive_took_other_rows", {
      shouldHaveGone: firstIds([...wanted].filter((id) => !got.has(id))),
      shouldHaveStayed: firstIds([...got].filter((id) => !wanted.has(id))),
    });
  }
  if (isNumber(archivedNow) && archivedNow !== shouldGo.length)
    problem("archive_reported_another_count", { reported: archivedNow, rows: shouldGo.length });
  for (const row of after) {
    const was = beforeByJob.get(Number(row.jobId));
    if (!was) continue;
    // Archiving never changes where an application stands.
    if (was.lane !== row.lane || was.reason !== row.reason)
      problem("archive_changed_a_status", {
        jobId: row.jobId,
        before: was.reason,
        after: row.reason,
      });
    if (row.archived && row.live) problem("archived_application_still_live", { jobId: row.jobId });
  }
  if (Array.isArray(restored)) {
    const key = (row) => `${row.jobId}:${row.lane}:${row.reason}:${Boolean(row.archived)}:${Boolean(row.live)}`;
    const want = new Set(before.map(key));
    const back = restored.map(key);
    const differing = back.filter((entry) => !want.has(entry));
    if (back.length !== before.length || differing.length)
      problem("restore_did_not_put_everything_back", {
        before: before.length,
        after: back.length,
        differing: differing.slice(0, 8),
      });
  }
  return { ok: issues.length === 0, issues, archived: shouldGo.length };
}
