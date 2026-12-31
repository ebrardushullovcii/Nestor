// Gate W, the status-rule journeys: W7 holds every screen's answer for every
// application against the others, the seed's own word and the stored facts;
// W8 archives everything, checks what went and what stayed, and puts it back.
// Both read what the running app's own screens read (the preload bridge and
// the DOM). Neither reads the product's rule or copies its SQL.
// Offline QA sensors only, never runtime product vetoes (ADR 0079).
import path from "node:path";
import {
  FILTER_OF_LANE,
  SENT_STAGES,
  evaluateArchiveEverything,
  evaluateStatusRuleTruth,
  readStatusFacts,
  untouchedExpectations,
} from "../evaluators/status-rule-truth.mjs";

/** The Applications chips, by the filters each one counts. */
const CHIP_FILTERS = {
  applying: ["applying"],
  ready: ["ready"],
  needs_you: ["needs_you", "unconfirmed", "awaiting_approval", "parked"],
  not_sent: ["not_sent"],
  applied: ["applied"],
  replied: ["replied"],
  assessment: ["assessment"],
  interview: ["interview"],
  offer: ["offer"],
  closed: ["rejected", "withdrawn", "no_reply"],
  rejected: ["rejected"],
  "tab-not-sent": ["ready", "needs_you", "unconfirmed", "awaiting_approval", "parked", "not_sent"],
  "tab-awaiting-reply": ["applied"],
  "tab-in-progress": ["replied", "assessment", "interview", "offer"],
  "tab-closed": ["rejected", "withdrawn", "no_reply"],
  all: [...Object.values(FILTER_OF_LANE), ...SENT_STAGES],
};

/**
 * What every screen's own reader says, through the same bridge the screens
 * call. One pass, no navigation: lists are read to the end, so ids can be
 * compared and not only totals.
 */
async function readEveryScreen(page) {
  return await page.evaluate(async () => {
    const nestor = window.nestor;
    const failures = [];
    const attempt = async (name, read, fallback) => {
      try {
        return await read();
      } catch (error) {
        failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
        return fallback;
      }
    };
    const listApplications = async (query) => {
      const rows = [];
      let cursor = null;
      let first = null;
      do {
        const next = await nestor.tracker.run("list_applications", {
          ...query,
          limit: 200,
          ...(cursor ? { cursor } : {}),
        });
        first ??= next;
        rows.push(...next.rows);
        cursor = next.nextCursor;
      } while (cursor && rows.length < 50_000);
      return { rows, first };
    };
    const pick = (row, archived) => ({
      jobId: row.id,
      lane: row.lane,
      reason: row.reason,
      live: row.live,
      archived,
      status: row.status,
      work: row.work,
    });

    const active = await attempt("applications", () => listApplications({}), null);
    const archived = await attempt(
      "archived applications",
      () => listApplications({ archived: true }),
      null,
    );
    if (!active || !archived) return { failures, applications: null };
    const applications = [
      ...active.rows.map((row) => pick(row, false)),
      ...archived.rows.map((row) => pick(row, true)),
    ];
    const counts = active.first.counts;
    const ids = {};
    for (const filter of Object.keys(counts))
      ids[filter] = await attempt(
        `filter ${filter}`,
        async () =>
          (await listApplications({ statuses: [filter] })).rows.map((row) => row.id),
        [],
      );
    const unconfirmedFilterIds = await attempt(
      "unconfirmed filter",
      async () =>
        (await listApplications({ activity: "unconfirmed" })).rows.map((row) => row.id),
      null,
    );

    const jobIds = applications.map((row) => row.jobId);
    const details = [];
    for (let start = 0; start < jobIds.length; start += 200) {
      const rows = await attempt(
        "application details",
        () => nestor.jobFinder.applicationsForJobs({ jobIds: jobIds.slice(start, start + 200) }),
        [],
      );
      for (const row of rows)
        details.push({ jobId: row.jobId, lane: row.status?.lane, reason: row.status?.reason });
    }

    const utcOffsetMinutes = -new Date().getTimezoneOffset();
    const summary = await attempt("home", () => nestor.home.summary({ utcOffsetMinutes }), null);

    const listOwn = async (state) => {
      const rows = [];
      let cursor = null;
      do {
        const next = await nestor.jobFinder.listApplications({
          state,
          limit: 200,
          ...(cursor ? { cursor } : {}),
        });
        rows.push(...next.rows);
        cursor = next.nextCursor;
      } while (cursor && rows.length < 50_000);
      return rows.map((row) => row.jobId);
    };
    const readyIds = await attempt("needs you ready list", () => listOwn("ready"), null);
    const unconfirmedIds = await attempt(
      "needs you unconfirmed list",
      () => listOwn("uncertain"),
      null,
    );
    const needsCounts = await attempt(
      "needs you counts",
      () => nestor.needsYou.run("needs_you_counts", {}),
      null,
    );
    const triage = await attempt(
      "needs you workbench",
      () => nestor.needsYou.triage("needs_you_triage", {}),
      null,
    );
    const behind = (items) =>
      (items ?? []).flatMap((item) => (item.applications ?? []).map((row) => row.jobId));
    const waitingIds = triage
      ? [
          ...behind(triage.answerOnce),
          ...(triage.onPage ?? []).flatMap((group) => behind(group.items)),
          ...behind(triage.writeUpload),
          ...behind(triage.parked),
        ]
      : null;

    const shortlisted = [];
    for (const stage of ["shortlisted", "resume"]) {
      let cursor = null;
      do {
        const next = await attempt(
          `shortlisted ${stage}`,
          () =>
            nestor.resumes.run("list_shortlisted", {
              stage,
              limit: 200,
              ...(cursor ? { cursor } : {}),
            }),
          null,
        );
        if (!next) break;
        for (const row of next.rows)
          if (row.application)
            shortlisted.push({
              jobId: row.id,
              lane: row.application.lane,
              reason: row.application.reason,
            });
        cursor = next.nextCursor;
      } while (cursor && shortlisted.length < 50_000);
    }

    const feed = await attempt("activity", () => nestor.activity.feed(), null);
    const palette = await attempt(
      "command palette",
      async () =>
        (await nestor.jobs.searchPalette({ text: "engineer", perStage: 50 }))
          .filter((match) => match.applicationReason)
          .map((match) => ({ jobId: match.id, reason: match.applicationReason })),
      null,
    );
    const stageCounts = await attempt("stage counts", () => nestor.jobs.run("stage_counts", {}), null);

    return {
      failures,
      applications,
      chips: {
        counts,
        ids,
        archivedIds: archived.rows.map((row) => row.id),
        archivedCount: active.first.archivedCount,
        unconfirmedFilterIds,
      },
      details,
      home: summary
        ? {
            lanes: summary.applications?.lanes ?? null,
            reasons: summary.applications?.reasons ?? null,
            sentInAll: summary.applications?.sentInAll ?? null,
          }
        : null,
      needsYou: {
        applicationActions: needsCounts?.applicationActions ?? 0,
        readyIds,
        unconfirmedIds,
        waitingIds,
      },
      shortlisted,
      activity: feed
        ? feed.applications.map((row) => ({
            jobId: row.jobId,
            lane: row.lane,
            reason: row.reason,
          }))
        : null,
      activityMoreQueued: feed?.moreQueuedApplications ?? 0,
      palette,
      stageSent: stageCounts ? (stageCounts.sentInAll ?? stageCounts.applied) : null,
    };
  });
}

/** Home's own words and numbers, as they stand on the screen. */
async function readHomeDom(page) {
  return await page
    .evaluate(() => {
      // The screen on show: a kept-alive route stays in the page, hidden.
      const main = [...document.querySelectorAll("main")].find(
        (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
      );
      if (!main) return null;
      const step = [
        ...main.querySelectorAll('[data-home-step-id="unconfirmed"][data-count]'),
      ].find((el) => !el.closest('[data-kept-route="hidden"], [inert]'));
      const raw = step?.getAttribute("data-count")?.trim() ?? "";
      const working = (main.innerText || "").match(
        /Apply is working on\s+(\d[\d,]*)\s+applications?/i,
      );
      return {
        unconfirmedStepCount: /^\d+$/.test(raw) ? Number(raw) : null,
        applyUnderWayDisplayed: working ? Number(working[1].replaceAll(",", "")) : 0,
      };
    })
    .catch(() => null);
}

/** The sidebar's "sent" figure under Applications. */
async function readSidebarSent(page) {
  return await page
    .evaluate(() => {
      const visible = (el) =>
        Boolean(el && (el.checkVisibility?.() ?? el.offsetParent !== null));
      const link = [...document.querySelectorAll("aside a, aside button")].find(
        (el) => visible(el) && /^Applications(?:\s|\d|$)/i.test((el.textContent || "").trim()),
      );
      if (!link) return null;
      const attr =
        link.getAttribute("data-count") ??
        link.querySelector("[data-count]")?.getAttribute("data-count");
      if (attr && /^\d+$/.test(attr.trim())) return Number(attr.trim());
      const figure = link.querySelector("[data-count-figure]");
      const match = (figure?.textContent || link.textContent || "").match(/(\d[\d,]*)/);
      return match ? Number(match[1].replaceAll(",", "")) : null;
    })
    .catch(() => null);
}

/** The grouped tabs and individual stage options the Applications screen shows. */
async function readChipsDom(page, { includeOptions = false } = {}) {
  const trigger = page
    .locator("main [data-application-filters-menu]:visible")
    .first();
  try {
    if (includeOptions) {
      await trigger.click({ timeout: 5_000 });
      await page
        .locator('[data-stage-count="ready"][data-count]:visible')
        .first()
        .waitFor({ timeout: 5_000 });
    }
    return await page
      .evaluate((readOptions) => {
        const main = [...document.querySelectorAll("main")].find(
          (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
        );
        if (!main) return null;
        const opener = main.querySelector("[data-application-filters-menu]");
        const panel = readOptions
          ? document.getElementById(opener?.getAttribute("aria-controls") ?? "")
          : null;
        const shown = {};
        for (const region of [main, panel]) {
          for (const chip of region?.querySelectorAll(
            "[data-stage-count][data-count]",
          ) ?? []) {
            if (!(chip.checkVisibility?.() ?? chip.offsetParent !== null))
              continue;
            const raw = (chip.getAttribute("data-count") || "").trim();
            if (/^\d+$/.test(raw))
              shown[chip.getAttribute("data-stage-count")] = Number(raw);
          }
        }
        return shown;
      }, includeOptions)
      .catch(() => null);
  } finally {
    if (includeOptions) await page.keyboard.press("Escape");
  }
}

/**
 * Clicks Home's "Check N unconfirmed sends" and reads the list it opens:
 * which filter is on, how many rows it says it has, and the rows on screen.
 */
async function openUnconfirmedFromHome(page, navTo, waitForUiSettled) {
  await navTo(page, "Home").catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  const step = page.locator('main [data-home-step-id="unconfirmed"]:visible').first();
  if ((await step.count().catch(() => 0)) === 0) {
    // The step can sit behind Home's "other steps" disclosure.
    const more = page
      .locator("main button:visible")
      .filter({ hasText: /\bother steps?\b|\bactions?\b/i })
      .first();
    if ((await more.count().catch(() => 0)) > 0) {
      await more.click({ timeout: 2_000 }).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    }
  }
  const action = page
    .locator('main [data-home-step-id="unconfirmed"]:visible button:visible')
    .filter({ hasText: /^Check$/i })
    .first();
  if ((await action.count().catch(() => 0)) === 0) return null;
  const clicked = await action
    .click({ timeout: 2_500 })
    .then(() => true)
    .catch(() => false);
  if (!clicked) return { clickFailed: true };
  await page
    .waitForFunction(
      () =>
        Boolean(
          [
            ...([...document.querySelectorAll("main")]
              .find((el) => !el.closest('[data-kept-route="hidden"], [inert]'))
              ?.querySelectorAll("[data-application-list-state]") ?? []),
          ].some((el) => !el.closest('[data-kept-route="hidden"], [inert]')),
        ),
      undefined,
      { timeout: 4_000 },
    )
    .catch(() => {});
  await waitForUiSettled(page, { frames: 3 });
  return await page
    .evaluate(() => {
      const main = [...document.querySelectorAll("main")].find(
        (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
      );
      const holder = [...(main?.querySelectorAll("[data-application-list-state]") ?? [])].find(
        (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
      );
      const parse = (value) => {
        try {
          return value ? JSON.parse(value) : null;
        } catch {
          return null;
        }
      };
      const filter = parse(holder?.getAttribute("data-application-list-state"));
      const list = parse(holder?.getAttribute("data-job-list-state"));
      // Only the list on show: other screens stay in the page, hidden, with
      // their own rows.
      const rowIds = [...(holder?.querySelectorAll("[data-list-row-id]") ?? [])]
        .filter(
          (row) =>
            !row.hasAttribute("data-exiting") &&
            !row.closest('[data-kept-route="hidden"], [inert]') &&
            (row.checkVisibility?.() ?? row.offsetParent !== null),
        )
        .map((row) => Number(row.getAttribute("data-list-row-id")))
        .filter(Number.isFinite);
      return {
        route: window.location.hash,
        activity: filter?.activity ?? null,
        total: typeof list?.total === "number" ? list.total : null,
        rowIds,
      };
    })
    .catch(() => null);
}

/**
 * Opens the first jobs of To review one after another and reads the words
 * each one's row and its own pane show. Null when the list has no jobs.
 */
async function readShortlistedRowsAndPanes(page, navTo, waitForUiSettled, limit = 8) {
  await navTo(page, "Shortlisted").catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  await page
    .locator('main [data-tab-count="to_review"]:visible')
    .first()
    .click({ timeout: 3_000 })
    .catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  const jobIds = await page
    .evaluate(
      (most) =>
        [...document.querySelectorAll("main [data-list-row-id]")]
          .filter(
            (row) =>
              !row.closest('[data-kept-route="hidden"], [inert]') &&
              (row.checkVisibility?.() ?? row.offsetParent !== null) &&
              row.querySelector("[data-shortlist-row-status]"),
          )
          .slice(0, most)
          .map((row) => Number(row.getAttribute("data-list-row-id"))),
      limit,
    )
    .catch(() => []);
  if (!jobIds.length) return null;
  const read = [];
  for (const jobId of jobIds) {
    await page
      .locator(`main [data-list-row-id="${jobId}"]:visible`)
      .first()
      .click({ timeout: 2_500 })
      .catch(() => {});
    const words = await page
      .waitForFunction(
        (id) => {
          const shown = (selector) =>
            [...document.querySelectorAll(selector)].find(
              (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
            );
          const pane = shown("main [data-resume-pane-job]");
          if (pane?.getAttribute("data-resume-pane-job") !== String(id)) return null;
          return {
            pane: pane.getAttribute("data-resume-pane-status"),
            row:
              shown(`main [data-list-row-id="${id}"] [data-shortlist-row-status]`)?.getAttribute(
                "data-shortlist-row-status",
              ) ?? null,
          };
        },
        jobId,
        { timeout: 4_000 },
      )
      .then((handle) => handle.jsonValue())
      .catch(() => null);
    read.push({ jobId, row: words?.row ?? null, pane: words?.pane ?? null });
  }
  return read;
}

/** Everything W7 and W8 compare, read once. */
async function takeStatusSnapshot({
  page,
  dataDir,
  seedInfo,
  navTo,
  waitForUiSettled,
  ensureApplicationsAllFilter,
  withScreens = true,
}) {
  const facts = readStatusFacts(dataDir ? path.join(dataDir, "job-finder.sqlite") : null);
  const screens = await readEveryScreen(page);
  if (!screens.applications) return { ...screens, facts };
  const expectations = Array.isArray(seedInfo?.statusExpectations)
    ? seedInfo.statusExpectations
    : null;
  const snapshot = {
    ...screens,
    facts: facts ?? undefined,
    ...(expectations
      ? {
          expected: untouchedExpectations(expectations, seedInfo.statusFacts, facts),
          expectedTotal: expectations.length,
        }
      : {}),
    sidebar: {},
  };
  if (!withScreens) return snapshot;

  await navTo(page, "Home").catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  const homeDom = await readHomeDom(page);
  if (snapshot.home) {
    snapshot.home.unconfirmedStepCount = homeDom ? homeDom.unconfirmedStepCount : null;
    snapshot.home.applyUnderWayDisplayed = homeDom ? homeDom.applyUnderWayDisplayed : null;
  }
  snapshot.sidebar.sent = await readSidebarSent(page);
  // The sidebar's own reader, for a window too narrow to show the figure.
  if (snapshot.sidebar.sent === null && typeof screens.stageSent === "number")
    snapshot.sidebar.sent = screens.stageSent;

  await navTo(page, "Applications").catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  await ensureApplicationsAllFilter(page).catch(() => {});
  const shown = await readChipsDom(page, { includeOptions: true });
  if (shown)
    snapshot.chips.dom = Object.fromEntries(
      Object.entries(shown)
        .filter(([group]) => CHIP_FILTERS[group])
        .map(([group, count]) => [group, { count, filters: CHIP_FILTERS[group] }]),
    );

  const panes = await readShortlistedRowsAndPanes(page, navTo, waitForUiSettled);
  if (panes) snapshot.shortlistPanes = panes;
  return snapshot;
}

const record = (id, name, { status, started, detail, assertions = [], extra = null }) => ({
  id,
  name,
  status,
  pass: status === "PASS",
  skippedOnRealProfile: false,
  durationMs: Date.now() - started,
  detail,
  assertions,
  ...(extra ? { extra } : {}),
});

const brief = (issues) =>
  issues
    .slice(0, 6)
    .map((issue) => {
      const { kind, ...rest } = issue;
      delete rest.rule;
      const detail = JSON.stringify(rest);
      return detail === "{}" ? kind : `${kind}${detail}`;
    })
    .join("; ");

/**
 * W7: one status on every screen. Same job, same words everywhere; every
 * number opens exactly the rows it counted; each application in one place;
 * Needs you holds only live applications; Home says Apply is working only
 * while Activity shows that work; and each seeded application is where the
 * seed put it.
 */
export async function runW7OneStatusOnEveryScreen(context) {
  const started = Date.now();
  const id = "w7_one_status_on_every_screen";
  const name = "One status on every screen";
  try {
    const snapshot = await takeStatusSnapshot(context);
    if (!snapshot.applications)
      return {
        workflow: record(id, name, {
          status: "FAIL",
          started,
          detail: `Could not read Applications: ${(snapshot.failures ?? []).join("; ")}`,
        }),
        statusTruth: null,
      };
    if (snapshot.home && snapshot.applications.some((row) => !row.archived && row.lane === "unconfirmed"))
      snapshot.home.opened = await openUnconfirmedFromHome(
        context.page,
        context.navTo,
        context.waitForUiSettled,
      );
    const evaluation = evaluateStatusRuleTruth(snapshot);
    for (const failure of snapshot.failures ?? [])
      evaluation.issues.push({ kind: "screen_reader_failed", rule: "D3/T2", detail: failure });
    if (snapshot.home?.opened?.clickFailed)
      evaluation.issues.push({ kind: "home_unconfirmed_step_dead_click", rule: "D3/T2" });
    const ok = evaluation.issues.length === 0;
    const lanes = {};
    for (const row of snapshot.applications)
      if (!row.archived) lanes[row.lane] = (lanes[row.lane] ?? 0) + 1;
    const statusTruth = {
      ok,
      checked: evaluation.checked,
      compared: evaluation.compared,
      issues: evaluation.issues,
      applications: snapshot.applications.length,
      archived: snapshot.applications.filter((row) => row.archived).length,
      lanes,
      seedExpectations: snapshot.expectedTotal ?? null,
      home: snapshot.home,
      sidebar: snapshot.sidebar,
      chipsOnScreen: snapshot.chips?.dom ?? null,
    };
    await context.navTo(context.page, "Applications").catch(() => {});
    await context.waitForUiSettled(context.page, { frames: 2 });
    await context.ensureApplicationsAllFilter(context.page).catch(() => {});
    return {
      workflow: record(id, name, {
        status: ok ? "PASS" : "FAIL",
        started,
        detail: ok
          ? `${snapshot.applications.length} application(s) read the same on ${Object.keys(evaluation.compared).length + 1} readers (${Object.entries(
              evaluation.compared,
            )
              .map(([screen, n]) => `${screen}=${n}`)
              .join(", ")}); lanes ${JSON.stringify(lanes)}`
          : `${evaluation.issues.length} issue(s): ${brief(evaluation.issues)}`,
        assertions: evaluation.checked,
        extra: { issues: evaluation.issues, compared: evaluation.compared },
      }),
      statusTruth,
    };
  } catch (error) {
    return {
      workflow: record(id, name, {
        status: "FAIL",
        started,
        detail: `w7:error(${error instanceof Error ? error.message : String(error)})`,
      }),
      statusTruth: null,
    };
  }
}

/**
 * W8: archive everything, then restore it. Exactly the applications that
 * ended go; every screen still agrees while they are gone; the open
 * Applications screen follows without being asked; and Undo puts every
 * application back where it was.
 */
export async function runW8ArchiveEverythingAndRestore(context) {
  const started = Date.now();
  const id = "w8_archive_everything_and_restore";
  const name = "Archive everything, then restore";
  const { page, navTo, waitForUiSettled, ensureApplicationsAllFilter } = context;
  const issues = [];
  const assertions = [];
  let undoId = null;
  try {
    const before = await takeStatusSnapshot({ ...context, withScreens: false });
    if (!before.applications) throw new Error("Could not read Applications before archiving.");

    // Stay on Applications, so its chips must follow the write by themselves.
    await navTo(page, "Applications").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    await ensureApplicationsAllFilter(page).catch(() => {});
    const chipsBefore = await readChipsDom(page);

    const archived = await page.evaluate(() =>
      window.nestor.tracker.run("set_archived", {
        selection: { filter: {}, except: [] },
        archived: true,
      }),
    );
    undoId = archived?.undoId ?? null;
    assertions.push(`archived=${archived?.changed ?? "n/a"}`);

    const after = await takeStatusSnapshot({ ...context, withScreens: false });
    if (!after.applications) throw new Error("Could not read Applications after archiving.");
    const kept = after.applications.filter((row) => !row.archived).length;
    // The first reading is the one that counts: a later one only tells a
    // slow refresh from a missing one.
    const readAll = async () => (await readChipsDom(page))?.all ?? null;
    const firstAll = await page
      .waitForFunction(
        (want) => {
          const chip = [...document.querySelectorAll("main")]
            .find((el) => !el.closest('[data-kept-route="hidden"], [inert]'))
            ?.querySelector('[data-stage-count="all"][data-count]');
          return Boolean(chip) && Number(chip.getAttribute("data-count")) === want;
        },
        kept,
        { timeout: 3_000 },
      )
      .then(() => kept)
      .catch(readAll);
    assertions.push(`open_screen_followed=${firstAll === kept}`);
    if (firstAll !== kept)
      issues.push({
        kind: "open_screen_did_not_follow_the_archive",
        rule: "D3/T2",
        before: chipsBefore?.all ?? null,
        shown: firstAll,
        expected: kept,
      });

    const whileArchived = evaluateStatusRuleTruth({ ...after, expected: undefined });
    issues.push(...whileArchived.issues);
    const moved = evaluateArchiveEverything({
      before: before.applications,
      archivedNow: archived?.changed,
      after: after.applications,
    });
    issues.push(...moved.issues);
    assertions.push(`should_archive=${moved.archived}`);

    let restoredRows = null;
    if (undoId !== null) {
      const undone = await page.evaluate(
        (undo) => window.nestor.tracker.run("undo_tracker_change", { undoId: undo }),
        undoId,
      );
      undoId = null;
      assertions.push(`restored=${undone?.changed ?? "n/a"}`);
      const restored = await takeStatusSnapshot({ ...context, withScreens: false });
      restoredRows = restored.applications;
      const back = evaluateArchiveEverything({
        before: before.applications,
        after: after.applications,
        restored: restoredRows ?? [],
      });
      issues.push(...back.issues.filter((issue) => issue.kind === "restore_did_not_put_everything_back"));
      const counts = (snapshot) => JSON.stringify(snapshot.chips?.counts ?? null);
      if (counts(restored) !== counts(before))
        issues.push({ kind: "counts_after_restore_differ", rule: "D3/T2" });
    } else if (moved.archived > 0) {
      issues.push({ kind: "archive_gave_no_undo", rule: "D3/T2" });
    }

    return record(id, name, {
      status: issues.length === 0 ? "PASS" : "FAIL",
      started,
      detail:
        issues.length === 0
          ? `Archived ${moved.archived} of ${before.applications.filter((row) => !row.archived).length} active application(s): exactly the ended ones. ${kept} stayed and still read the same on every screen; Undo put all ${before.applications.length} back.`
          : `${issues.length} issue(s): ${brief(issues)}`,
      assertions,
      extra: { issues },
    });
  } catch (error) {
    return record(id, name, {
      status: "FAIL",
      started,
      detail: `w8:error(${error instanceof Error ? error.message : String(error)})`,
      assertions,
      extra: { issues },
    });
  } finally {
    // Never leave the workspace archived for the gates that follow.
    if (undoId !== null)
      await page
        .evaluate(
          (undo) => window.nestor.tracker.run("undo_tracker_change", { undoId: undo }),
          undoId,
        )
        .catch(() => {});
    await navTo(page, "Applications").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    await ensureApplicationsAllFilter(page).catch(() => {});
  }
}
