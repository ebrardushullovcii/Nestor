// The status-rule truth check itself: a workspace where every screen agrees
// passes, and each way the screens can disagree is caught by name.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  evaluateArchiveEverything,
  evaluateStatusRuleTruth,
  readStatusFacts,
  untouchedExpectations,
} from "./evaluators/status-rule-truth.mjs";

const row = (jobId, lane, reason, extra = {}) => ({
  jobId,
  lane,
  reason,
  live: !extra.archived && lane !== "sent" && lane !== "not_sent",
  archived: false,
  status: lane === "sent" ? "applied" : lane === "not_sent" ? "not_sent" : "applying",
  work: null,
  ...extra,
});

/** Nine applications, one of each kind a screen has to tell apart. */
function agreeingSnapshot() {
  const applications = [
    row(1, "sent", "sent"),
    row(2, "sent", "sent", { status: "rejected" }),
    row(3, "working", "filling"),
    row(4, "working", "ai_funding"),
    row(5, "unconfirmed", "check_send"),
    row(6, "needs_you", "question"),
    row(7, "ready", "ready_to_send"),
    row(8, "not_sent", "failed"),
    row(9, "not_sent", "stopped", { archived: true }),
  ];
  return {
    applications,
    chips: {
      counts: {
        applying: 2,
        ready: 1,
        needs_you: 1,
        unconfirmed: 1,
        awaiting_approval: 0,
        parked: 0,
        not_sent: 1,
        applied: 1,
        rejected: 1,
      },
      ids: {
        applying: [3, 4],
        ready: [7],
        needs_you: [6],
        unconfirmed: [5],
        awaiting_approval: [],
        parked: [],
        not_sent: [8],
        applied: [1],
        rejected: [2],
      },
      archivedIds: [9],
      archivedCount: 1,
      unconfirmedFilterIds: [5],
      dom: {
        applying: { count: 2, filters: ["applying"] },
        needs_you: {
          count: 2,
          filters: ["needs_you", "unconfirmed", "awaiting_approval", "parked"],
        },
      },
    },
    details: applications.map(({ jobId, lane, reason }) => ({ jobId, lane, reason })),
    shortlisted: [{ jobId: 6, lane: "needs_you", reason: "question" }],
    activity: [
      { jobId: 3, lane: "working", reason: "filling" },
      { jobId: 4, lane: "working", reason: "ai_funding" },
      { jobId: 1, lane: "sent", reason: "sent" },
    ],
    activityMoreQueued: 0,
    palette: [{ jobId: 7, reason: "ready_to_send" }],
    home: {
      lanes: {
        sent: 2,
        working: 2,
        unconfirmed: 1,
        needs_you: 1,
        parked: 0,
        awaiting_approval: 0,
        ready: 1,
        not_sent: 1,
      },
      reasons: { sent: 2, filling: 1, ai_funding: 1 },
      sentInAll: 2,
      applyUnderWayDisplayed: 1,
      unconfirmedStepCount: 1,
      opened: { activity: "unconfirmed", total: 1, rowIds: [5] },
    },
    sidebar: { sent: 2 },
    needsYou: {
      applicationActions: 2,
      readyIds: [7],
      unconfirmedIds: [5],
      waitingIds: [6],
    },
    facts: [
      fact(1, { state: "submitted", submitted: true, trackerStatus: "applied" }),
      fact(2, { state: "submitted", submitted: true, trackerStatus: "rejected" }),
      fact(3, { state: "running" }),
      fact(4, { state: "failed" }),
      fact(5, { state: "uncertain" }),
      fact(6, { state: "needs_you", openItems: 1 }),
      fact(7, { state: "ready" }),
      fact(8, { state: "failed", trackerStatus: "not_sent" }),
      fact(9, { state: "stopped", trackerStatus: "not_sent", archived: true }),
    ],
    expected: [
      { jobId: 1, lane: "sent", archived: false },
      { jobId: 5, lane: "unconfirmed", archived: false },
      { jobId: 9, lane: "not_sent", archived: true },
    ],
    expectedTotal: 3,
  };
}

function fact(jobId, extra = {}) {
  return {
    jobId,
    applicationId: jobId,
    trackerStatus: "applying",
    archived: false,
    stage: "resume",
    hideOwner: null,
    state: "queued",
    disposition: null,
    postingClosed: false,
    attempt: 1,
    updatedAt: 1,
    submitted: false,
    openItems: 0,
    parkedItems: 0,
    resume: "tailored:ready:1",
    ...extra,
  };
}

const kinds = (result) => new Set(result.issues.map((issue) => issue.kind));

test("a workspace where every screen agrees passes every status check", () => {
  const result = evaluateStatusRuleTruth(agreeingSnapshot());
  assert.deepEqual(result.issues, []);
  assert.equal(result.ok, true);
  for (const check of [
    "each_application_in_one_place",
    "chips_on_screen_match_their_rows",
    "same_status_on_every_screen",
    "home_counts_open_their_rows",
    "sidebar_sent_is_home_sent",
    "unconfirmed_count_opens_its_rows",
    "clicking_the_count_opens_its_rows",
    "needs_you_holds_only_live_applications",
    "home_apply_working_matches_activity",
    "lanes_match_stored_facts",
    "seeded_applications_are_where_the_seed_put_them",
  ])
    assert.ok(result.checked.includes(check), check);
  assert.deepEqual(result.compared, {
    details: 9,
    shortlisted: 1,
    activity: 3,
    palette: 1,
    seed: 3,
  });
});

test("an application in two places, in none, or under the wrong filter is caught", () => {
  const twice = agreeingSnapshot();
  twice.chips.ids.ready = [7, 6];
  twice.chips.counts.ready = 2;
  const twiceKinds = kinds(evaluateStatusRuleTruth(twice));
  assert.ok(twiceKinds.has("application_in_two_places"));
  assert.ok(twiceKinds.has("application_under_wrong_filter"));

  const nowhere = agreeingSnapshot();
  nowhere.chips.ids.not_sent = [];
  nowhere.chips.counts.not_sent = 0;
  assert.ok(kinds(evaluateStatusRuleTruth(nowhere)).has("application_in_no_place"));

  const miscounted = agreeingSnapshot();
  miscounted.chips.counts.applying = 5;
  assert.ok(kinds(evaluateStatusRuleTruth(miscounted)).has("chip_count_vs_rows"));

  const onScreen = agreeingSnapshot();
  onScreen.chips.dom.needs_you.count = 1;
  assert.ok(kinds(evaluateStatusRuleTruth(onScreen)).has("chip_on_screen_vs_rows"));

  const archivedListed = agreeingSnapshot();
  archivedListed.chips.ids.not_sent = [8, 9];
  archivedListed.chips.counts.not_sent = 2;
  const archivedKinds = kinds(evaluateStatusRuleTruth(archivedListed));
  assert.ok(archivedKinds.has("archived_application_still_listed"));
  assert.ok(archivedKinds.has("application_under_wrong_filter"));
});

test("a job that reads differently on another screen is caught, with the screen named", () => {
  const snapshot = agreeingSnapshot();
  snapshot.shortlisted = [{ jobId: 6, lane: "working", reason: "queued" }];
  snapshot.palette = [{ jobId: 7, reason: "failed" }];
  const result = evaluateStatusRuleTruth(snapshot);
  const differing = result.issues.filter((issue) =>
    ["status_differs_between_screens", "lane_differs_between_screens"].includes(issue.kind),
  );
  assert.deepEqual(
    differing.map((issue) => [issue.kind, issue.screen, issue.jobId]),
    [
      ["status_differs_between_screens", "shortlisted", 6],
      ["lane_differs_between_screens", "shortlisted", 6],
      ["status_differs_between_screens", "palette", 7],
    ],
  );
});

test("a Shortlisted job whose pane says something else than its row is caught", () => {
  const agreeing = agreeingSnapshot();
  agreeing.shortlistPanes = [
    { jobId: 5, row: "Sent? Check the site", pane: "Sent? Check the site" },
    { jobId: 8, row: "Could not apply", pane: "Could not apply" },
  ];
  const clean = evaluateStatusRuleTruth(agreeing);
  assert.equal(clean.ok, true, JSON.stringify(clean.issues));
  assert.equal(clean.compared.shortlistPanes, 2);

  const disagreeing = agreeingSnapshot();
  disagreeing.shortlistPanes = [
    { jobId: 5, row: "Sent? Check the site", pane: "Needs approval" },
    { jobId: 8, row: "Could not apply", pane: null },
  ];
  const caught = evaluateStatusRuleTruth(disagreeing);
  assert.deepEqual(
    caught.issues.map(({ kind, jobId }) => [kind, jobId]),
    [
      ["shortlisted_row_vs_pane", 5],
      ["shortlisted_job_not_readable", 8],
    ],
  );
});

test("a number that does not open the rows it counted is caught", () => {
  const home = agreeingSnapshot();
  home.home.lanes.ready = 4;
  home.home.sentInAll = 9;
  home.home.unconfirmedStepCount = 3;
  home.sidebar.sent = 7;
  const homeKinds = kinds(evaluateStatusRuleTruth(home));
  for (const kind of [
    "home_count_vs_rows",
    "sent_in_all_vs_rows",
    "home_unconfirmed_step_vs_rows",
    "sidebar_sent_vs_home_sent",
  ])
    assert.ok(homeKinds.has(kind), kind);

  // The old disagreement: Home counted one set of sends, the filter listed another.
  const filter = agreeingSnapshot();
  filter.chips.unconfirmedFilterIds = [5, 8];
  assert.ok(kinds(evaluateStatusRuleTruth(filter)).has("unconfirmed_filter_vs_lane"));

  const opened = agreeingSnapshot();
  opened.home.opened = { activity: null, total: 2, rowIds: [5, 8] };
  const openedKinds = kinds(evaluateStatusRuleTruth(opened));
  for (const kind of [
    "home_unconfirmed_step_opened_another_list",
    "opened_list_has_other_rows",
    "opened_list_total_vs_count",
    "opened_list_rows_vs_count",
  ])
    assert.ok(openedKinds.has(kind), kind);

  const hidden = agreeingSnapshot();
  hidden.home.unconfirmedStepCount = null;
  assert.ok(
    kinds(evaluateStatusRuleTruth(hidden)).has("missing_observation:home_unconfirmed_step"),
  );
});

test("Needs you holding an archived, ended or unlisted application is caught", () => {
  const snapshot = agreeingSnapshot();
  snapshot.needsYou.waitingIds = [6, 9, 8];
  snapshot.needsYou.readyIds = [7, 3];
  snapshot.needsYou.applicationActions = 5;
  const found = kinds(evaluateStatusRuleTruth(snapshot));
  for (const kind of [
    "needs_you_holds_application_that_is_not_live",
    "needs_you_card_holds_application_not_waiting",
    "needs_you_ready_list_vs_lane",
    "needs_you_actions_vs_lists",
  ])
    assert.ok(found.has(kind), kind);

  const unreachable = agreeingSnapshot();
  unreachable.needsYou.waitingIds = [];
  assert.ok(
    kinds(evaluateStatusRuleTruth(unreachable)).has("waiting_application_behind_no_card"),
  );
});

test('Home saying "Apply is working" with no work in Activity is caught', () => {
  const ghost = agreeingSnapshot();
  ghost.applications = ghost.applications.map((entry) =>
    entry.lane === "working" ? { ...entry, lane: "not_sent", reason: "stopped", live: false, status: "not_sent" } : entry,
  );
  ghost.chips.ids.applying = [];
  ghost.chips.counts.applying = 0;
  ghost.chips.ids.not_sent = [3, 4, 8];
  ghost.chips.counts.not_sent = 3;
  ghost.chips.dom.applying.count = 0;
  ghost.details = ghost.applications.map(({ jobId, lane, reason }) => ({ jobId, lane, reason }));
  ghost.activity = [{ jobId: 1, lane: "sent", reason: "sent" }];
  ghost.home.lanes.working = 0;
  ghost.home.lanes.not_sent = 3;
  ghost.facts = ghost.facts.map((entry) =>
    [3, 4].includes(entry.jobId) ? { ...entry, state: "stopped", trackerStatus: "not_sent" } : entry,
  );
  // Home still words one application as under way.
  assert.ok(
    kinds(evaluateStatusRuleTruth(ghost)).has(
      "home_says_apply_is_working_with_no_work_in_activity",
    ),
  );

  const unseen = agreeingSnapshot();
  unseen.activity = [{ jobId: 1, lane: "sent", reason: "sent" }];
  assert.ok(kinds(evaluateStatusRuleTruth(unseen)).has("activity_work_vs_working_lane"));

  const stray = agreeingSnapshot();
  stray.activity.push({ jobId: 8, lane: "working", reason: "queued" });
  const strayKinds = kinds(evaluateStatusRuleTruth(stray));
  assert.ok(strayKinds.has("activity_shows_work_that_is_not_working"));
});

/** The agreeing workspace plus one queued application whose resume is still being written. */
function withResumeWait() {
  const snapshot = agreeingSnapshot();
  snapshot.applications.push(row(11, "working", "writing_resume"));
  snapshot.chips.ids.applying = [3, 4, 11];
  snapshot.chips.counts.applying = 3;
  snapshot.chips.dom.applying.count = 3;
  snapshot.details = snapshot.applications.map(({ jobId, lane, reason }) => ({ jobId, lane, reason }));
  snapshot.home.lanes.working = 3;
  snapshot.home.reasons.writing_resume = 1;
  snapshot.facts.push(fact(11, { state: "queued", resume: "tailored:writing:0" }));
  return snapshot;
}

test("an application waiting for its resume is in the Applying list and is not Apply's work", () => {
  // Home still says "working on 1", and Activity lists the two it listed.
  assert.deepEqual(evaluateStatusRuleTruth(withResumeWait()).issues, []);

  const counted = withResumeWait();
  counted.home.applyUnderWayDisplayed = 2;
  assert.ok(kinds(evaluateStatusRuleTruth(counted)).has("home_apply_working_vs_rows"));

  const listed = withResumeWait();
  listed.activity.push({ jobId: 11, lane: "working", reason: "writing_resume" });
  const listedKinds = kinds(evaluateStatusRuleTruth(listed));
  assert.ok(listedKinds.has("activity_lists_a_resume_wait_as_apply_work"));
  assert.ok(listedKinds.has("activity_work_vs_working_lane"));

  // Called queued, so counted as work, while its resume is still being written.
  const miscalled = withResumeWait();
  miscalled.applications = miscalled.applications.map((entry) =>
    entry.jobId === 11 ? { ...entry, reason: "queued" } : entry,
  );
  miscalled.details = miscalled.applications.map(({ jobId, lane, reason }) => ({ jobId, lane, reason }));
  miscalled.activity.push({ jobId: 11, lane: "working", reason: "queued" });
  miscalled.home.applyUnderWayDisplayed = 2;
  assert.deepEqual(
    evaluateStatusRuleTruth(miscalled).issues.map((issue) => [issue.kind, issue.jobId]),
    [["work_counted_while_its_resume_is_written", 11]],
  );
});

test("a send the ledger holds as confirmed may read as sent, and nothing else may", () => {
  // The row still says the send is unsure; the ledger has the confirmation.
  const confirmed = agreeingSnapshot();
  confirmed.applications = confirmed.applications.map((entry) =>
    entry.jobId === 5 ? row(5, "sent", "sent") : entry,
  );
  confirmed.details = confirmed.applications.map(({ jobId, lane, reason }) => ({ jobId, lane, reason }));
  confirmed.chips.ids.unconfirmed = [];
  confirmed.chips.counts.unconfirmed = 0;
  confirmed.chips.ids.applied = [1, 5];
  confirmed.chips.counts.applied = 2;
  confirmed.chips.unconfirmedFilterIds = [];
  confirmed.chips.dom.needs_you.count = 1;
  confirmed.home.lanes.sent = 3;
  confirmed.home.lanes.unconfirmed = 0;
  confirmed.home.sentInAll = 3;
  confirmed.home.unconfirmedStepCount = null;
  confirmed.home.opened = null;
  confirmed.sidebar.sent = 3;
  confirmed.needsYou.unconfirmedIds = [];
  confirmed.needsYou.applicationActions = 1;
  confirmed.expected = confirmed.expected.filter((entry) => entry.jobId !== 5);
  confirmed.facts = confirmed.facts.map((entry) =>
    entry.jobId === 5 ? { ...entry, ledgerConfirmed: true } : entry,
  );
  assert.deepEqual(evaluateStatusRuleTruth(confirmed).issues, []);

  // The same reading with nothing in the ledger is not a send.
  const unfounded = JSON.parse(JSON.stringify(confirmed));
  unfounded.facts = unfounded.facts.map((entry) =>
    entry.jobId === 5 ? { ...entry, ledgerConfirmed: false } : entry,
  );
  assert.deepEqual(
    evaluateStatusRuleTruth(unfounded).issues.map((issue) => [issue.kind, issue.jobId]),
    [["sent_lane_vs_stored_fact", 5]],
  );
});

test("a lane that the stored facts cannot mean is caught", () => {
  const snapshot = agreeingSnapshot();
  snapshot.facts = snapshot.facts.map((entry) => {
    if (entry.jobId === 7) return { ...entry, state: "stopped" };
    if (entry.jobId === 5) return { ...entry, state: "failed" };
    if (entry.jobId === 6) return { ...entry, state: "failed", openItems: 0 };
    if (entry.jobId === 3) return { ...entry, postingClosed: true };
    if (entry.jobId === 8) return { ...entry, state: "submitted", submitted: true };
    if (entry.jobId === 9) return { ...entry, archived: false };
    return entry;
  });
  const found = kinds(evaluateStatusRuleTruth(snapshot));
  for (const kind of [
    "ready_lane_without_filled_form",
    "stopped_application_not_ended",
    "unconfirmed_lane_without_open_send",
    "needs_you_lane_with_nothing_open",
    "live_application_on_closed_posting",
    "sent_lane_vs_stored_fact",
    "confirmed_send_not_shown_as_sent",
    "archived_flag_vs_stored_fact",
  ])
    assert.ok(found.has(kind), kind);

  // An application that says it waits on the person with nothing open on
  // this attempt is not in Needs you: nobody is sent there to find nothing.
  const nothingOpen = agreeingSnapshot();
  nothingOpen.facts = nothingOpen.facts.map((entry) =>
    entry.jobId === 6 ? { ...entry, state: "needs_you", openItems: 0 } : entry,
  );
  assert.deepEqual(
    evaluateStatusRuleTruth(nothingOpen).issues.map((issue) => [issue.kind, issue.jobId]),
    [["needs_you_lane_with_nothing_open", 6]],
  );

  // A send only the person can settle stays theirs after its posting closed.
  const closedSend = agreeingSnapshot();
  closedSend.facts = closedSend.facts.map((entry) =>
    entry.jobId === 5 ? { ...entry, hideOwner: "closed_listing" } : entry,
  );
  assert.deepEqual(evaluateStatusRuleTruth(closedSend).issues, []);
});

test("a seeded application in another lane is caught, and one the run changed is left out", () => {
  const snapshot = agreeingSnapshot();
  snapshot.expected.push({ jobId: 7, lane: "not_sent", archived: false });
  snapshot.expected.push({ jobId: 8, lane: "not_sent", archived: true });
  snapshot.expected.push({ jobId: 77, lane: "ready", archived: false });
  const result = evaluateStatusRuleTruth(snapshot);
  assert.deepEqual(
    result.issues.map((issue) => [issue.kind, issue.jobId]),
    [
      ["seeded_application_in_another_lane", 7],
      ["seeded_application_in_another_lane", 8],
      ["seeded_application_missing", 77],
    ],
  );

  const seeded = [fact(1), fact(2, { state: "needs_you", openItems: 1 }), fact(3)];
  const now = [
    fact(1),
    // Answered since: the application moved on, so the seed's word is stale.
    fact(2, { state: "queued", openItems: 0, updatedAt: 2 }),
    // Parked since: nothing about the application row changed.
    fact(3, { parkedItems: 1 }),
  ];
  const expectations = [1, 2, 3, 4].map((jobId) => ({ jobId, lane: "working", archived: false }));
  assert.deepEqual(
    untouchedExpectations(expectations, seeded, now).map((entry) => entry.jobId),
    [1],
  );

  const none = agreeingSnapshot();
  none.expected = [];
  assert.ok(
    kinds(evaluateStatusRuleTruth(none)).has("no_seeded_application_left_to_compare"),
  );
});

test("archive everything takes exactly what ended, and restore puts it all back", () => {
  const before = [
    row(1, "sent", "sent"),
    row(2, "sent", "sent", { status: "rejected" }),
    row(3, "working", "filling"),
    row(6, "needs_you", "question"),
    row(8, "not_sent", "failed"),
    row(10, "not_sent", "resume_failed", { work: "queued" }),
    row(9, "not_sent", "stopped", { archived: true }),
  ];
  const archive = (ids) =>
    before.map((entry) =>
      ids.includes(entry.jobId) ? { ...entry, archived: true, live: false } : entry,
    );
  const right = evaluateArchiveEverything({
    before,
    archivedNow: 2,
    after: archive([2, 8]),
    restored: before,
  });
  assert.deepEqual(right.issues, []);
  assert.equal(right.archived, 2);

  // It took an application still waiting on the person and left an ended one.
  const wrong = evaluateArchiveEverything({
    before,
    archivedNow: 2,
    after: archive([2, 6]),
    restored: before,
  });
  assert.deepEqual(wrong.issues[0], {
    kind: "archive_took_other_rows",
    rule: "D3/T2",
    shouldHaveGone: [8],
    shouldHaveStayed: [6],
  });

  const changed = archive([2, 8]).map((entry) =>
    entry.jobId === 3 ? { ...entry, lane: "not_sent", reason: "stopped" } : entry,
  );
  assert.ok(
    kinds(evaluateArchiveEverything({ before, archivedNow: 2, after: changed })).has(
      "archive_changed_a_status",
    ),
  );
  assert.ok(
    kinds(
      evaluateArchiveEverything({
        before,
        archivedNow: 2,
        after: archive([2, 8]),
        restored: archive([8]),
      }),
    ).has("restore_did_not_put_everything_back"),
  );
});

test("readStatusFacts reads plain stored facts and nothing of the product's rule", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-status-facts-"));
  try {
    const file = path.join(dir, "job-finder.sqlite");
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY, stage TEXT, hide_owner TEXT);
      CREATE TABLE tracker (job_id INTEGER PRIMARY KEY, status TEXT, archived_at INTEGER);
      CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER, state TEXT, disposition TEXT,
        posting_closed INTEGER DEFAULT 0, attempt INTEGER DEFAULT 1, updated_at INTEGER, submitted_at INTEGER);
      CREATE TABLE resumes (job_id INTEGER PRIMARY KEY, level TEXT, state TEXT, approved_at INTEGER);
      CREATE TABLE needs_you (id INTEGER PRIMARY KEY, resolved_at INTEGER, parked_at INTEGER);
      CREATE TABLE application_needs_you (application_id INTEGER, attempt INTEGER, task_id INTEGER);
      CREATE TABLE send_outcomes (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, value TEXT NOT NULL);
      -- The ledger confirms job 1's send; the other two records confirm nothing.
      INSERT INTO send_outcomes VALUES ('a', '1', '{"outcome":"outcome_uncertain"}'),
        ('b', '1', '{"outcome":"submitted"}'), ('c', '2', 'not json');
      INSERT INTO jobs VALUES (1, 'resume', NULL), (2, 'applied', NULL), (3, 'found', NULL);
      INSERT INTO tracker VALUES (1, 'applying', NULL), (2, 'interview', 9);
      INSERT INTO applications VALUES (10, 1, 'needs_you', NULL, 0, 2, 5, NULL), (20, 2, 'submitted', NULL, 0, 1, 6, 6);
      INSERT INTO resumes VALUES (1, 'aggressive', 'ready', NULL);
      INSERT INTO needs_you VALUES (100, NULL, NULL), (101, NULL, 7), (102, 8, NULL), (103, NULL, NULL);
      -- Open, parked, resolved, and one from an earlier attempt.
      INSERT INTO application_needs_you VALUES (10, 2, 100), (10, 2, 101), (10, 2, 102), (10, 1, 103);
    `);
    db.close();
    const facts = readStatusFacts(file);
    assert.deepEqual(
      facts.map((entry) => [
        entry.jobId,
        entry.state,
        entry.trackerStatus,
        entry.archived,
        entry.submitted,
        entry.openItems,
        entry.parkedItems,
        entry.resume,
        entry.ledgerConfirmed,
      ]),
      [
        [1, "needs_you", "applying", false, false, 1, 1, "aggressive:ready:0", true],
        [2, "submitted", "interview", true, true, 0, 0, null, false],
      ],
    );
    assert.equal(readStatusFacts(path.join(dir, "missing.sqlite")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
