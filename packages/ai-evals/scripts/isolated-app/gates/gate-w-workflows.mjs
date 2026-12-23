// Gate W — Real Click-Through Human Workflow Journeys (`gate_w_human_workflows`).
// Exercises real Playwright UI clicks + DOM + SQLite + cross-screen algebraic
// truth across BOTH synthetic scale seeds and disposable real-profile clones (`--data`).
// Offline QA sensors only — never runtime product vetoes (ADR 0079).
import path from "node:path";
import {
  evaluateExternalBrowserTruth,
  evaluateTruthEquations,
  readSqlTruthSnapshot,
} from "../evaluators/truth-equations.mjs";
import {
  runW7OneStatusOnEveryScreen,
  runW8ArchiveEverythingAndRestore,
} from "./gate-w-status-rule.mjs";

/** The Needs you tab whose number the header badge must agree with. */
export const WORKBENCH_TAB = {
  selector: 'main [role="radio"], main [role="tab"], main button',
  label: "workbench",
};

/**
 * Waits until a count is on screen as a number. A tab or chip shows "–" until
 * its first read returns, and a check that looks in that instant finds no
 * number to compare. One that never comes is still reported as missing.
 */
export async function waitForShownCount(
  page,
  { selector, label = "" },
  { maxMs = 3_000 } = {},
) {
  return page
    .waitForFunction(
      (wanted) => {
        const shown = [...document.querySelectorAll(wanted.selector)].filter(
          (el) =>
            !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
            (el.checkVisibility?.() ?? el.offsetParent !== null) &&
            (el.textContent || "").trim().toLowerCase().startsWith(wanted.label),
        );
        return (
          shown.length > 0 && shown.every((el) => /\d/.test(el.textContent || ""))
        );
      },
      { selector, label },
      { timeout: maxMs, polling: "raf" },
    )
    .then(() => true)
    .catch(() => false);
}

/**
 * Reads an integer count from a DOM element preferring explicit `data-count` /
 * `[data-count]` / `[data-count-figure]` attributes, with graceful text fallback.
 */
async function readHeaderAndScreenCounts(page) {
  return await page
    .evaluate(() => {
      const isVis = (el) =>
        Boolean(
          el &&
            !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
            (el.checkVisibility?.() ?? el.offsetParent !== null),
        );
      const readDataCount = (el) => {
        if (!el) return null;
        const attr =
          el.getAttribute?.("data-count") ??
          el.querySelector?.("[data-count]")?.getAttribute?.("data-count");
        if (attr !== null && attr !== undefined && /^\d+$/.test(attr.trim())) {
          return Number(attr.trim());
        }
        return null;
      };
      const readCount = (el) => {
        const direct = readDataCount(el);
        if (direct !== null) return direct;
        if (!el) return null;
        const fig = el.querySelector?.("[data-count-figure]");
        const raw = (fig?.textContent || el.textContent || "").trim();
        const m = raw.match(/(\d[\d,]*)/);
        return m ? Number(m[1].replaceAll(",", "")) : null;
      };
      const nyTestId = document.querySelector(
        '[data-testid="header-needs-you-badge"]',
      );
      const nyBtn =
        nyTestId && isVis(nyTestId)
          ? nyTestId
          : [...document.querySelectorAll("header button, aside button")].find(
              (b) =>
                isVis(b) &&
                /^Needs you(?::|\s|\d|$)/i.test(
                  (b.getAttribute("aria-label") || b.textContent || "").trim(),
                ),
            );
      let headerNeedsYouBadge = null;
      if (nyBtn) {
        headerNeedsYouBadge = readCount(nyBtn);
        if (headerNeedsYouBadge === null) {
          const aria = nyBtn.getAttribute("aria-label") || "";
          const m = aria.match(/(\d[\d,]*)/);
          headerNeedsYouBadge = m ? Number(m[1].replaceAll(",", "")) : 0;
        }
      }
      const slBtn = [
        ...document.querySelectorAll("aside a, aside button"),
      ].find(
        (b) => isVis(b) && /^Shortlisted(?:\s|\d|$)/i.test((b.textContent || "").trim()),
      );
      return {
        headerNeedsYouBadge,
        shortlistedNavCount: slBtn ? readCount(slBtn) : null,
      };
    })
    .catch(() => ({ headerNeedsYouBadge: null, shortlistedNavCount: null }));
}

function makeWorkflowRecord(
  id,
  name,
  {
    status = "PASS",
    skippedOnRealProfile = false,
    detail = "",
    assertions = [],
    durationMs = 0,
    extra = null,
  } = {},
) {
  return {
    id,
    name,
    status,
    pass: status === "PASS",
    skippedOnRealProfile: Boolean(skippedOnRealProfile),
    durationMs,
    detail,
    assertions,
    ...(extra ? { extra } : {}),
  };
}

/**
 * W1 — Shortlisted › Approved Bulk vs Single Parity.
 * Exercises real `Approved` tab click, `Select` mode toggle, 1-row and multi-row
 * selection, verifying toolbar `Apply N` / `Fill N` text & enabled state match
 * SQLite `bulkApplyReadyIds` (including `reapprovedSkippedJobId` on synthetic seeds).
 */
async function runW1ShortlistedApprovedBulkParity({
  page,
  sqlTruth,
  seedInfo,
  navTo,
  waitForUiSettled,
  exitListSelectModeIfActive,
}) {
  const started = Date.now();
  const assertions = [];
  const failures = [];
  let observed = {
    approvedRowCount: 0,
    sqlBulkApplyReadyApprovedCount: sqlTruth.sqlBulkApplyReadyApprovedCount,
    preloadBulkReadyCount: null,
    headerBulkLabel: null,
    singleSelectLabel: null,
    singleSelectEnabled: null,
    multiSelectLabel: null,
    multiSelectCount: null,
    reapprovedRowVerified: null,
  };

  try {
    await navTo(page, "Shortlisted");
    await waitForUiSettled(page, { frames: 2 });
    await exitListSelectModeIfActive(page).catch(() => {});

    // Click the real `Approved` tab button
    const approvedTab = page
      .locator('main [role="radio"]:visible, main [role="tab"]:visible, main button:visible')
      .filter({ hasText: /^Approved(?:\s|\d|$)/i })
      .first();
    if ((await approvedTab.count().catch(() => 0)) === 0) {
      failures.push("w1:approved_tab_not_found");
    } else {
      await approvedTab.click({ timeout: 5_000 });
      await waitForUiSettled(page, { frames: 2 });
      assertions.push("clicked_approved_tab");
    }

    // Query preload list for Approved (`stage: "resume"`) to verify bulk eligibility
    const approvedList = await page
      .evaluate(async () => {
        const res = await window.nestor?.resumes?.run?.("list_shortlisted", {
          stage: "resume",
          limit: 200,
        });
        const rows = Array.isArray(res?.rows) ? res.rows : [];
        return {
          total: Number(res?.total ?? rows.length),
          bulkApplyReadyCount: Number(res?.bulkApplyReadyCount ?? 0),
          bulkApplyReadyWithoutEmployerBlockersCount: Number(
            res?.bulkApplyReadyWithoutEmployerBlockersCount ??
              res?.bulkApplyReadyCount ??
              0,
          ),
          bulkEligibleIds: rows.filter((r) => r?.canApplyInBulk).map((r) => Number(r.id)),
          rowIds: rows.map((r) => Number(r.id)),
        };
      })
      .catch(() => null);

    observed.preloadBulkReadyCount = approvedList?.bulkApplyReadyCount ?? null;
    observed.preloadUnblockedBulkReadyCount =
      approvedList?.bulkApplyReadyWithoutEmployerBlockersCount ?? null;
    observed.approvedRowCount = approvedList?.total ?? 0;

    if (
      typeof sqlTruth.sqlBulkApplyReadyApprovedCount === "number" &&
      approvedList &&
      approvedList.bulkApplyReadyCount !== sqlTruth.sqlBulkApplyReadyApprovedCount
    ) {
      failures.push(
        `w1:preload_bulk_ready_mismatch(preload=${approvedList.bulkApplyReadyCount},sql=${sqlTruth.sqlBulkApplyReadyApprovedCount})`,
      );
    }
    if (
      typeof sqlTruth.sqlBulkApplyReadyUnblockedCount === "number" &&
      approvedList &&
      approvedList.bulkApplyReadyWithoutEmployerBlockersCount !==
        sqlTruth.sqlBulkApplyReadyUnblockedCount
    ) {
      failures.push(
        `w1:preload_unblocked_bulk_ready_mismatch(preload=${approvedList.bulkApplyReadyWithoutEmployerBlockersCount},sql=${sqlTruth.sqlBulkApplyReadyUnblockedCount})`,
      );
    }

    if (seedInfo?.reapprovedSkippedJobId && approvedList) {
      const inBulk = approvedList.bulkEligibleIds.includes(
        Number(seedInfo.reapprovedSkippedJobId),
      );
      observed.reapprovedRowVerified = inBulk;
      assertions.push(`reapproved_skipped_eligible=${inBulk}`);
      if (!inBulk) {
        failures.push(
          `w1:reapproved_skipped_not_bulk_eligible(jobId=${seedInfo.reapprovedSkippedJobId})`,
        );
      }
    }

    // Read visible header bulk action label + `data-tab-count="approved"` DOM attribute
    const domHeaderInfo = await page
      .evaluate(() => {
        const activeMain = [...document.querySelectorAll("main")].find(
          (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
        );
        const btn = activeMain
          ? [
              ...activeMain.querySelectorAll(
                "button, [data-shortlisted-apply-status]",
              ),
            ].find(
              (el) =>
                (el.checkVisibility?.() ?? el.offsetParent !== null) &&
                /^(?:Apply to \d|Fill \d|No jobs ready|No forms ready|\d[\d,]* needs? approval)/i.test(
                  (el.textContent || "").trim(),
                ),
            )
          : null;
        const approvedTabEl = activeMain?.querySelector(
          '[data-tab-count="approved"][data-count]',
        );
        const rawApprovedCount = approvedTabEl?.getAttribute?.("data-count");
        return {
          headerBulkLabel: btn ? (btn.textContent || "").trim() : null,
          approvedTabDomCount:
            rawApprovedCount && /^\d+$/.test(rawApprovedCount.trim())
              ? Number(rawApprovedCount.trim())
              : null,
        };
      })
      .catch(() => ({ headerBulkLabel: null, approvedTabDomCount: null }));
    observed.headerBulkLabel = domHeaderInfo.headerBulkLabel;
    observed.approvedTabDomCount = domHeaderInfo.approvedTabDomCount;
    if (
      typeof approvedList?.bulkApplyReadyWithoutEmployerBlockersCount === "number" &&
      approvedList.bulkApplyReadyWithoutEmployerBlockersCount > 0 &&
      domHeaderInfo.headerBulkLabel
    ) {
      const m = domHeaderInfo.headerBulkLabel.match(/^(?:Apply to|Fill)\s+(\d[\d,]*)/i);
      if (m) {
        const visibleBulkCount = Number(m[1].replaceAll(",", ""));
        assertions.push(`header_bulk_button=${domHeaderInfo.headerBulkLabel}`);
        if (visibleBulkCount !== approvedList.bulkApplyReadyWithoutEmployerBlockersCount) {
          failures.push(
            `w1:header_bulk_button_mismatch(ui=${visibleBulkCount},expected=${approvedList.bulkApplyReadyWithoutEmployerBlockersCount},label=${domHeaderInfo.headerBulkLabel})`,
          );
        }
      }
    }

    const visibleRows = await page
      .locator("main [data-list-row-id]:visible")
      .count()
      .catch(() => 0);

    if (visibleRows > 0 && (approvedList?.bulkEligibleIds?.length ?? 0) > 0) {
      const bulkEligibleSet = new Set(
        sqlTruth.sqlBulkApplyReadyApprovedIds.length > 0
          ? sqlTruth.sqlBulkApplyReadyApprovedIds
          : approvedList.bulkEligibleIds,
      );

      // Click the real `Select` button to enter multi-select mode
      const selectBtn = page
        .locator("main button:visible")
        .filter({ hasText: /^Select$/i })
        .first();
      if ((await selectBtn.count().catch(() => 0)) > 0) {
        await selectBtn.click({ timeout: 5_000 });
        await waitForUiSettled(page, { frames: 2 });
        assertions.push("entered_select_mode");

        try {
          // Pick 1 visible bulk-eligible row (preferring reapprovedSkippedJobId)
          const visibleRowIds = await page
            .evaluate(() => {
              return [...document.querySelectorAll("main [data-list-row-id]")]
                .filter((el) => el.checkVisibility?.() ?? el.offsetParent !== null)
                .map((el) => Number(el.getAttribute("data-list-row-id")))
                .filter((id) => Number.isFinite(id) && id > 0);
            })
            .catch(() => []);

          const targetIds = [];
          if (
            seedInfo?.reapprovedSkippedJobId &&
            visibleRowIds.includes(Number(seedInfo.reapprovedSkippedJobId))
          ) {
            targetIds.push(Number(seedInfo.reapprovedSkippedJobId));
          }
          for (const id of visibleRowIds) {
            if (bulkEligibleSet.has(id) && !targetIds.includes(id)) {
              targetIds.push(id);
            }
            if (targetIds.length >= 2) break;
          }

          const clickRowCheckbox = async (jobId) => {
            const row = page
              .locator(`main [data-list-row-id="${jobId}"]:visible`)
              .first();
            const checkbox = row
              .locator('[role="checkbox"], input[type="checkbox"]')
              .first();
            if ((await checkbox.count().catch(() => 0)) > 0) {
              await checkbox.click({ timeout: 4_000 });
            } else {
              await row.click({ timeout: 4_000 });
            }
            await waitForUiSettled(page, { frames: 2 });
          };

          const readBulkToolbarButton = async () =>
            await page
              .evaluate(() => {
                const btns = [...document.querySelectorAll("main button")].filter(
                  (b) =>
                    (b.checkVisibility?.() ?? b.offsetParent !== null) &&
                    /^(Apply|Fill)\s+\d+/i.test((b.textContent || "").trim()),
                );
                const btn = btns[0] ?? null;
                if (!btn) return null;
                const text = (btn.textContent || "").trim();
                const m = text.match(/(\d[\d,]*)/);
                return {
                  text,
                  count: m ? Number(m[1].replaceAll(",", "")) : null,
                  disabled: Boolean(btn.disabled || btn.getAttribute("aria-disabled") === "true"),
                };
              })
              .catch(() => null);

          if (targetIds.length >= 1) {
            await clickRowCheckbox(targetIds[0]);
            const afterOne = await readBulkToolbarButton();
            observed.singleSelectLabel = afterOne?.text ?? null;
            observed.singleSelectEnabled = afterOne ? !afterOne.disabled : false;
            assertions.push(
              `single_select_button=${afterOne?.text ?? "missing"}(disabled=${afterOne?.disabled ?? "n/a"})`,
            );
            if (!afterOne || afterOne.count !== 1 || afterOne.disabled) {
              failures.push(
                `w1:single_eligible_row_dropped_to_zero_or_disabled(jobId=${targetIds[0]},btn=${JSON.stringify(afterOne)})`,
              );
            }
          }

          if (targetIds.length >= 2) {
            await clickRowCheckbox(targetIds[1]);
            const afterTwo = await readBulkToolbarButton();
            observed.multiSelectLabel = afterTwo?.text ?? null;
            observed.multiSelectCount = afterTwo?.count ?? null;
            assertions.push(
              `multi_select_button=${afterTwo?.text ?? "missing"}(disabled=${afterTwo?.disabled ?? "n/a"})`,
            );
            if (!afterTwo || afterTwo.count !== 2 || afterTwo.disabled) {
              failures.push(
                `w1:multi_select_mismatch(expected=2,btn=${JSON.stringify(afterTwo)})`,
              );
            }
          }
        } finally {
          await exitListSelectModeIfActive(page).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      } else {
        failures.push("w1:select_mode_button_missing_on_populated_approved_tab");
      }
    } else {
      assertions.push(
        `approved_tab_empty_or_zero_eligible(rows=${visibleRows},sqlBulkReady=${sqlTruth.sqlBulkApplyReadyApprovedCount ?? 0})`,
      );
    }
  } catch (error) {
    failures.push(
      `w1:error(${error instanceof Error ? error.message : String(error)})`,
    );
  }

  return makeWorkflowRecord(
    "w1_shortlisted_approved_bulk_parity",
    "Shortlisted › Approved Bulk vs Single Parity",
    {
      status: failures.length === 0 ? "PASS" : "FAIL",
      skippedOnRealProfile: false,
      durationMs: Date.now() - started,
      detail:
        failures.length === 0
          ? `approvedRows=${observed.approvedRowCount}, bulkReady=${observed.preloadBulkReadyCount ?? "n/a"}, single=${observed.singleSelectLabel ?? "n/a"}, multi=${observed.multiSelectLabel ?? "n/a"}`
          : failures.join("; "),
      assertions,
      extra: observed,
    },
  );
}

/**
 * W2 — Archive + Deep-Link + No Resurrection.
 * Verifies archived rows never surface in Needs you (`answer_progress` or
 * Workbench DOM), and `/job-finder/applications?jobId=<archivedId>` auto-switches
 * to Archived and renders visible `[data-job-detail-id="<id>"]`.
 */
async function runW2ArchiveDeepLinkNoResurrection({
  page,
  isSyntheticSeed,
  seedInfo,
  navTo,
  waitForUiSettled,
  ensureApplicationsAllFilter,
}) {
  const started = Date.now();
  if (!isSyntheticSeed || !seedInfo?.archivedAnswerRunJobId) {
    return makeWorkflowRecord(
      "w2_archive_deeplink_no_resurrection",
      "Archive + Deep-Link + No Resurrection",
      {
        status: "SKIPPED",
        skippedOnRealProfile: !isSyntheticSeed,
        durationMs: Date.now() - started,
        detail: !isSyntheticSeed
          ? "Skipped synthetic-fixture-only archive check on real-profile clone"
          : "No seeded archivedAnswerRunJobId in this preset",
      },
    );
  }

  const targetId = Number(seedInfo.archivedAnswerRunJobId);
  const assertions = [];
  const failures = [];

  try {
    await navTo(page, "Needs you");
    await waitForUiSettled(page, { frames: 2 });

    const answerProgressLeaked = await page
      .evaluate(async (id) => {
        const rows = await window.nestor?.needsYou?.triage?.(
          "answer_progress",
          {},
        );
        return Array.isArray(rows) && rows.some((r) => Number(r?.jobId) === id);
      }, targetId)
      .catch(() => true);
    assertions.push(`answer_progress_excluded=${!answerProgressLeaked}`);
    if (answerProgressLeaked) {
      failures.push(`w2:archived_leaked_in_answer_progress(jobId=${targetId})`);
    }

    const domLeaked = await page
      .evaluate((id) => {
        return Boolean(
          document.querySelector(
            `main [data-job-id="${id}"], main [data-list-row-id="${id}"]`,
          ),
        );
      }, targetId)
      .catch(() => false);
    assertions.push(`needs_you_dom_excluded=${!domLeaked}`);
    if (domLeaked) {
      failures.push(`w2:archived_leaked_in_needs_you_dom(jobId=${targetId})`);
    }

    // Follow deep link to archived job in Applications
    await page.evaluate((id) => {
      window.location.hash = `#/job-finder/applications?jobId=${id}`;
    }, targetId);
    await page
      .waitForFunction(
        (id) => {
          const detail = document.querySelector(`main [data-job-detail-id="${id}"]`);
          return Boolean(
            detail && (detail.checkVisibility?.() ?? detail.offsetParent !== null),
          );
        },
        targetId,
        { timeout: 1_000 },
      )
      .catch(() => {});
    await waitForUiSettled(page, { frames: 2 });

    const revealState = await page
      .evaluate((id) => {
        const detail = document.querySelector(`main [data-job-detail-id="${id}"]`);
        const detailVisible = Boolean(
          detail && (detail.checkVisibility?.() ?? detail.offsetParent !== null),
        );
        const archivedToggleActive = [
          ...document.querySelectorAll("main button"),
        ].some(
          (b) =>
            (b.checkVisibility?.() ?? b.offsetParent !== null) &&
            /Archived/i.test((b.textContent || "").trim()) &&
            (b.getAttribute("aria-pressed") === "true" ||
              b.getAttribute("data-state") === "on"),
        );
        return { detailVisible, archivedToggleActive };
      }, targetId)
      .catch(() => ({ detailVisible: false, archivedToggleActive: false }));

    assertions.push(
      `deep_link_revealed=${revealState.detailVisible}(archivedView=${revealState.archivedToggleActive})`,
    );
    if (!revealState.detailVisible) {
      failures.push(
        `w2:archived_deep_link_not_revealed(jobId=${targetId})`,
      );
    }
  } catch (error) {
    failures.push(
      `w2:error(${error instanceof Error ? error.message : String(error)})`,
    );
  } finally {
    await page
      .evaluate(() => {
        window.location.hash = "#/job-finder/applications";
      })
      .catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    await ensureApplicationsAllFilter(page).catch(() => {});
  }

  return makeWorkflowRecord(
    "w2_archive_deeplink_no_resurrection",
    "Archive + Deep-Link + No Resurrection",
    {
      status: failures.length === 0 ? "PASS" : "FAIL",
      skippedOnRealProfile: false,
      durationMs: Date.now() - started,
      detail:
        failures.length === 0
          ? `archived jobId=${targetId} excluded from Needs you and auto-revealed on deep link`
          : failures.join("; "),
      assertions,
    },
  );
}

/**
 * W3 — Dirty Kept-Alive Filter Deep-Link Stress.
 * Sets restrictive filters on Find jobs, Shortlisted, and Applications,
 * navigates away to Home, then follows a deep link (`?job=` / `?jobId=`)
 * to a known target job outside that filter and asserts the target detail
 * `[data-job-detail-id="<id>"]` renders visibly. Restores clean filters.
 */
async function runW3DirtyKeptAliveDeepLinkStress({
  page,
  areas,
  navTo,
  waitForUiSettled,
  ensureApplicationsAllFilter,
  ensureShortlistedPopulatedTab,
}) {
  const started = Date.now();
  const assertions = [];
  const failures = [];
  const exercisedScreens = [];
  const skippedScreens = [];
  const NOMATCH_QUERY = "zzzz_dogfood_nomatch_w3";

  const inScope = (areaId) => !areas || areas.includes(areaId);

  const setAndClearFilterProbe = async ({
    screenName,
    expectedRoutePrefix,
    hashForJob,
    pickRows,
    prepareScreen,
    restoreScreen,
  }) => {
    await navTo(page, screenName);
    await waitForUiSettled(page, { frames: 2 });
    if (prepareScreen) await prepareScreen();

    const rows = await pickRows();
    const targetRow = rows[1] ?? rows[0] ?? null;
    const otherRow = rows.length >= 2 ? rows[0] : null;
    if (!targetRow) {
      skippedScreens.push(`${screenName}:no_target_job_available`);
      assertions.push(`${screenName}:no_target_job_available`);
      return;
    }

    const targetId = targetRow.id;
    let companyFilterDirtied = false;
    let searchFilterDirtied = false;

    try {
      // 1) Dirty employer/company filter via the real `[data-filter-company-trigger]`
      //    button on another visible row so kept-alive company filter hides targetId.
      if (otherRow && otherRow.id !== targetId) {
        const otherRowEl = page
          .locator(`main [data-list-row-id="${otherRow.id}"]:visible`)
          .first();
        if ((await otherRowEl.count().catch(() => 0)) > 0) {
          await otherRowEl.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
      const companyTrigger = page
        .locator("main [data-filter-company-trigger]:visible")
        .first();
      if ((await companyTrigger.count().catch(() => 0)) > 0) {
        await companyTrigger.click({ timeout: 4_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        companyFilterDirtied =
          (await page
            .locator("main [data-company-filter-bar]:visible")
            .count()
            .catch(() => 0)) > 0;
      }

      // 2) Also dirty the text search filter with a guaranteed-nomatch query so
      //    targetId is hidden even when all visible rows share one employer.
      const searchInput = page
        .locator(
          'main input[type="search"]:visible, main input[placeholder*="Find a job" i]:visible, main input[placeholder*="Search" i]:visible, main input[placeholder*="Filter" i]:visible, main input[placeholder*="Company" i]:visible',
        )
        .first();
      if ((await searchInput.count().catch(() => 0)) > 0) {
        await searchInput.click({ timeout: 4_000 });
        await searchInput.fill(NOMATCH_QUERY);
        await waitForUiSettled(page, { frames: 2 });
        searchFilterDirtied = true;
      }

      if (!companyFilterDirtied && !searchFilterDirtied) {
        failures.push(
          `w3:${screenName}_no_filter_control_exercised(targetJobId=${targetId})`,
        );
        return;
      }
      exercisedScreens.push(
        `${screenName}(company=${companyFilterDirtied},search=${searchFilterDirtied})`,
      );

      // Navigate away so kept-alive route retains its dirty filter state
      await navTo(page, "Home");
      await waitForUiSettled(page, { frames: 2 });

      // Follow deep link to target job outside the dirty filter(s)
      const targetHash = hashForJob(targetId);
      await page.evaluate((h) => {
        window.location.hash = h;
      }, targetHash);
      await page
        .waitForFunction(
          (id) => {
            const detail = document.querySelector(
              `main [data-job-detail-id="${id}"]`,
            );
            if (detail && (detail.checkVisibility?.() ?? detail.offsetParent !== null)) {
              return true;
            }
            const row = document.querySelector(
              `main [data-list-row-id="${id}"][data-selected="true"], main [data-list-row-id="${id}"][aria-selected="true"]`,
            );
            return Boolean(row && (row.checkVisibility?.() ?? row.offsetParent !== null));
          },
          targetId,
          { timeout: 1_200 },
        )
        .catch(() => {});
      await waitForUiSettled(page, { frames: 2 });

      const landedHash = await page
        .evaluate(() => String(window.location.hash || ""))
        .catch(() => "");
      if (
        expectedRoutePrefix &&
        !landedHash.startsWith(expectedRoutePrefix)
      ) {
        failures.push(
          `w3:${screenName}_unexpected_redirect(jobId=${targetId},expected=${expectedRoutePrefix},actual=${landedHash})`,
        );
      }

      const detailVisible = await page
        .evaluate((id) => {
          const detail = document.querySelector(
            `main [data-job-detail-id="${id}"]`,
          );
          if (detail && (detail.checkVisibility?.() ?? detail.offsetParent !== null)) {
            return true;
          }
          const row = document.querySelector(
            `main [data-list-row-id="${id}"][data-selected="true"], main [data-list-row-id="${id}"][aria-selected="true"]`,
          );
          return Boolean(row && (row.checkVisibility?.() ?? row.offsetParent !== null));
        }, targetId)
        .catch(() => false);

      assertions.push(
        `${screenName}:deep_link_job=${targetId}:companyDirty=${companyFilterDirtied}:searchDirty=${searchFilterDirtied}:visible=${detailVisible}`,
      );
      if (!detailVisible) {
        failures.push(
          `w3:${screenName}_dirty_filter_blocked_deeplink(jobId=${targetId},companyDirty=${companyFilterDirtied},searchDirty=${searchFilterDirtied},hash=${targetHash})`,
        );
      }
    } finally {
      // Always clean up on `screenName` itself (never leave stale filters behind
      // if a deep link redirected away from `screenName`).
      await navTo(page, screenName).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const clearCompanyBtn = page
        .locator(
          'main [data-company-filter-bar] button[aria-label^="Clear employer filter"]:visible, main [data-company-filter-bar] button:visible',
        )
        .first();
      if ((await clearCompanyBtn.count().catch(() => 0)) > 0) {
        await clearCompanyBtn.click({ timeout: 3_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      const inputNow = page
        .locator(
          'main input[type="search"]:visible, main input[placeholder*="Find a job" i]:visible, main input[placeholder*="Search" i]:visible, main input[placeholder*="Filter" i]:visible, main input[placeholder*="Company" i]:visible',
        )
        .first();
      if ((await inputNow.count().catch(() => 0)) > 0) {
        const curVal = await inputNow.inputValue().catch(() => "");
        if (curVal) {
          await inputNow.fill("").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
      const clearBtn = page
        .locator("main button:visible")
        .filter({ hasText: /^(?:Clear(?:\s+filters?)?|Show all employers)$/i })
        .first();
      if ((await clearBtn.count().catch(() => 0)) > 0) {
        await clearBtn.click({ timeout: 3_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      if (restoreScreen) await restoreScreen();
    }
  };

  const pickVisibleRows = async () =>
    await page
      .evaluate(() => {
        return [...document.querySelectorAll("main [data-list-row-id]")]
          .filter(
            (el) =>
              !el.closest('[data-kept-route="hidden"], [inert]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          )
          .map((el) => ({
            id: Number(el.getAttribute("data-list-row-id")),
            text: (el.innerText || "").trim().slice(0, 120),
          }))
          .filter((row) => Number.isFinite(row.id) && row.id > 0);
      })
      .catch(() => []);

  try {
    if (inScope("find-jobs") || inScope("home")) {
      await setAndClearFilterProbe({
        screenName: "Find jobs",
        expectedRoutePrefix: "#/job-finder/discovery",
        hashForJob: (id) => `#/job-finder/discovery?job=${id}`,
        prepareScreen: async () => {
          // Ensure Find jobs is on the `Found` tab with clean filters before
          // picking a target row so `?job=` stays on Find jobs instead of
          // redirecting an `applied`/`resume` job to Applications/Shortlisted.
          const foundTab = page
            .locator('main [role="tab"]:visible, main [role="radio"]:visible, main button:visible')
            .filter({ hasText: /^Found(?:\s|\d|$)/i })
            .first();
          if ((await foundTab.count().catch(() => 0)) > 0) {
            await foundTab.click({ timeout: 3_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
          const clearCompany = page
            .locator('main [data-company-filter-bar] button:visible')
            .first();
          if ((await clearCompany.count().catch(() => 0)) > 0) {
            await clearCompany.click({ timeout: 2_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
          const searchBox = page
            .locator('main input[type="search"]:visible, main input[placeholder*="Find a job" i]:visible')
            .first();
          if ((await searchBox.count().catch(() => 0)) > 0) {
            const val = await searchBox.inputValue().catch(() => "");
            if (val) {
              await searchBox.fill("").catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
            }
          }
        },
        pickRows: async () => {
          // Prefer genuine `stage === "found"` rows via preload so we never
          // accidentally pick a redirected job even if tabs look similar.
          const foundPage = await page
            .evaluate(async () => {
              const res = await window.nestor?.jobs?.run?.("list_jobs", {
                stage: "found",
                limit: 10,
              });
              return Array.isArray(res?.rows)
                ? res.rows.map((r) => ({ id: Number(r.id), text: String(r.title ?? "") }))
                : [];
            })
            .catch(() => []);
          const visible = await pickVisibleRows();
          if (foundPage.length > 0 && visible.length > 0) {
            const foundIds = new Set(foundPage.map((r) => r.id));
            const visibleFound = visible.filter((r) => foundIds.has(r.id));
            if (visibleFound.length > 0) return visibleFound;
          }
          return visible;
        },
      });
    }

    if (inScope("shortlisted") || inScope("home")) {
      await setAndClearFilterProbe({
        screenName: "Shortlisted",
        expectedRoutePrefix: "#/job-finder/review-queue",
        hashForJob: (id) => `#/job-finder/review-queue?jobId=${id}`,
        prepareScreen: async () => {
          await page
            .waitForFunction(
              () => String(window.location.hash || "").startsWith("#/job-finder/review-queue"),
              null,
              { timeout: 2_500 },
            )
            .catch(() => {});
          await ensureShortlistedPopulatedTab(page).catch(() => {});
        },
        pickRows: async () => {
          const validIds = await page
            .evaluate(async () => {
              const [rev, appr] = await Promise.all([
                window.nestor?.jobs?.run?.("list_jobs", { stage: "shortlisted", limit: 30 }),
                window.nestor?.jobs?.run?.("list_jobs", { stage: "resume", limit: 30 }),
              ]);
              const ids = [];
              for (const res of [rev, appr]) {
                if (Array.isArray(res?.rows)) {
                  for (const r of res.rows) {
                    const id = Number(r.id);
                    if (Number.isFinite(id) && id > 0) ids.push(id);
                  }
                }
              }
              return ids;
            })
            .catch(() => []);
          const visible = await pickVisibleRows();
          if (validIds.length > 0 && visible.length > 0) {
            const validSet = new Set(validIds);
            const matched = visible.filter((r) => validSet.has(r.id));
            if (matched.length > 0) return matched;
          }
          return visible;
        },
      });
    }

    if (inScope("applications") || inScope("home")) {
      await setAndClearFilterProbe({
        screenName: "Applications",
        expectedRoutePrefix: "#/job-finder/applications",
        hashForJob: (id) => `#/job-finder/applications?jobId=${id}`,
        prepareScreen: async () => {
          await ensureApplicationsAllFilter(page).catch(() => {});
        },
        pickRows: pickVisibleRows,
        restoreScreen: async () => {
          await ensureApplicationsAllFilter(page).catch(() => {});
        },
      });
    }
  } catch (error) {
    failures.push(
      `w3:error(${error instanceof Error ? error.message : String(error)})`,
    );
  }

  const w3Status =
    failures.length > 0
      ? "FAIL"
      : exercisedScreens.length === 0
        ? "SKIPPED"
        : "PASS";

  return makeWorkflowRecord(
    "w3_dirty_kept_alive_deeplink_stress",
    "Dirty Kept-Alive Filter Deep-Link Stress",
    {
      status: w3Status,
      skippedOnRealProfile: false,
      durationMs: Date.now() - started,
      detail:
        w3Status === "PASS"
          ? `verified deep-link reveal past dirty filters across ${exercisedScreens.length} screen(s) (${assertions.join(", ")})`
          : w3Status === "SKIPPED"
            ? `No target row or filter control exercised (${skippedScreens.join(", ") || "no_screens_in_scope"})`
            : failures.join("; "),
      assertions,
      extra: {
        exercisedScreens,
        skippedScreens,
      },
    },
  );
}

/**
 * W4 — Assessment Status + Notes Save + `Needs a date` Truth.
 * Opens Schedule row overflow menu → clicks `Update status & notes…` → sets
 * status + note → clicks real `Save` button → verifies persisted note & status
 * via `window.nestor.tracker.run` AND verifies `submittedUndatedAssessmentJobId`
 * remains excluded from `Needs a date`.
 */
async function runW4AssessmentStatusNotesSave({
  page,
  isSyntheticSeed,
  seedInfo,
  navTo,
  waitForUiSettled,
}) {
  const started = Date.now();
  if (!isSyntheticSeed || !(seedInfo?.scheduleEvents > 0)) {
    return makeWorkflowRecord(
      "w4_assessment_status_notes_and_needs_a_date",
      "Assessment Status + Notes Save + Needs a date Truth",
      {
        status: "SKIPPED",
        skippedOnRealProfile: !isSyntheticSeed,
        durationMs: Date.now() - started,
        detail: !isSyntheticSeed
          ? "Skipped synthetic Schedule mutation on real-profile clone"
          : "No seeded Schedule events in this preset",
      },
    );
  }

  const assertions = [];
  const failures = [];
  const NOTE_MARKER = "Dogfood W4 verified round notes";
  let savedEventCheck = null;

  try {
    await navTo(page, "Schedule");
    await waitForUiSettled(page, { frames: 2 });

    const overflowButtons = page.locator(
      'main [data-schedule-row-menu]:visible, main button[aria-haspopup="menu"]:visible',
    );
    const btnCount = await overflowButtons.count().catch(() => 0);
    let dialogOpened = false;

    for (let i = 0; i < Math.min(btnCount, 6); i += 1) {
      await overflowButtons.nth(i).click({ timeout: 4_000 });
      await waitForUiSettled(page, { frames: 2 });
      const updateItem = page
        .locator('[role="menu"] button:visible')
        .filter({ hasText: /Update status\s*&\s*notes/i })
        .first();
      if ((await updateItem.count().catch(() => 0)) > 0) {
        await updateItem.click({ timeout: 4_000 });
        await waitForUiSettled(page, { frames: 2 });
        dialogOpened = true;
        assertions.push(`opened_outcome_dialog(row=${i})`);
        break;
      }
      await page.keyboard.press("Escape").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    }

    if (!dialogOpened) {
      failures.push("w4:could_not_open_update_status_and_notes_dialog");
    } else {
      const dialog = page.locator('[role="dialog"]:visible').last();
      const selectEl = dialog.locator("select").first();
      const textareaEl = dialog.locator("textarea").first();
      const saveBtn = dialog
        .locator("button:visible")
        .filter({ hasText: /^Save$/i })
        .first();

      // Choose a non-default status (`in_progress` if assessment, else `completed`)
      const chosenStatus = await selectEl
        .evaluate((sel) => {
          const values = [...sel.options].map((o) => o.value);
          if (values.includes("in_progress")) return "in_progress";
          if (values.includes("completed")) return "completed";
          return values[1] ?? values[0] ?? "submitted";
        })
        .catch(() => "in_progress");

      await selectEl.selectOption(chosenStatus);
      await textareaEl.fill(NOTE_MARKER);
      await waitForUiSettled(page, { frames: 1 });
      await saveBtn.click({ timeout: 5_000 });
      await dialog
        .waitFor({ state: "hidden", timeout: 2_000 })
        .catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      assertions.push(`saved_outcome(status=${chosenStatus})`);

      // Verify persistence via real strict command `window.nestor.tracker.run("list_schedule", { scope: "all" })`
      savedEventCheck = await page
        .evaluate(
          async ({ marker, expectedStatus, submittedUndatedJobId }) => {
            const sched = await window.nestor?.tracker?.run?.("list_schedule", {
              scope: "all",
              limit: 500,
            });
            const events = Array.isArray(sched?.events) ? sched.events : [];
            const matched = events.find((item) => {
              const ev = item?.event ?? item;
              return (
                typeof ev?.body === "string" &&
                ev.body.includes(marker) &&
                ev?.eventStatus === expectedStatus
              );
            });
            const undated = Array.isArray(sched?.undated) ? sched.undated : [];
            const submittedLeaked = Boolean(
              submittedUndatedJobId &&
                undated.some(
                  (u) => Number(u?.jobId) === Number(submittedUndatedJobId),
                ),
            );
            return {
              persisted: Boolean(matched),
              matchedEventId: matched?.event?.id ?? matched?.id ?? null,
              undatedCount: undated.length,
              submittedLeaked,
            };
          },
          {
            marker: NOTE_MARKER,
            expectedStatus: chosenStatus,
            submittedUndatedJobId: seedInfo.submittedUndatedAssessmentJobId,
          },
        )
        .catch((err) => ({
          persisted: false,
          error: err instanceof Error ? err.message : String(err),
          matchedEventId: null,
          undatedCount: null,
          submittedLeaked: false,
        }));

      assertions.push(
        `persisted=${Boolean(savedEventCheck?.persisted)},submittedUndatedExcluded=${!savedEventCheck?.submittedLeaked}`,
      );
      if (!savedEventCheck?.persisted) {
        failures.push(
          `w4:saved_status_and_notes_not_persisted(status=${chosenStatus})`,
        );
      }
      if (savedEventCheck?.submittedLeaked) {
        failures.push(
          `w4:submitted_undated_assessment_leaked_into_needs_a_date(jobId=${seedInfo.submittedUndatedAssessmentJobId})`,
        );
      }
    }
  } catch (error) {
    failures.push(
      `w4:error(${error instanceof Error ? error.message : String(error)})`,
    );
  }

  return makeWorkflowRecord(
    "w4_assessment_status_notes_and_needs_a_date",
    "Assessment Status + Notes Save + Needs a date Truth",
    {
      status: failures.length === 0 ? "PASS" : "FAIL",
      skippedOnRealProfile: false,
      durationMs: Date.now() - started,
      detail:
        failures.length === 0
          ? `saved status+notes persisted (eventId=${savedEventCheck?.matchedEventId ?? "?"}) and submitted undated assessment stayed excluded`
          : failures.join("; "),
      assertions,
      extra: savedEventCheck,
    },
  );
}

/**
 * Reads live Settings › App & device external-browser UI truth snapshot inside
 * the Settings popup modal (ensuring `App & device` section is active first).
 */
async function probeSettingsExternalBrowser(
  page,
  { navTo, selectSettingsSection, waitForUiSettled },
) {
  await navTo(page, "Settings");
  if (typeof selectSettingsSection === "function") {
    await selectSettingsSection(page, "App & device").catch(() => {});
  } else {
    const appDeviceBtn = page
      .locator(
        '[data-settings-modal] nav[aria-label="Settings sections"] button, nav[aria-label="Settings sections"] button, nav[aria-label="Settings sections"] a',
      )
      .filter({ hasText: /^App & device$/i })
      .first();
    if ((await appDeviceBtn.count().catch(() => 0)) > 0) {
      await appDeviceBtn.click({ timeout: 4_000 }).catch(() => {});
    }
  }
  await page
    .waitForFunction(
      () => {
        const el = document.querySelector("[data-settings-external-browser]");
        return Boolean(el && (el.checkVisibility?.() ?? el.offsetParent !== null));
      },
      null,
      { timeout: 1_500 },
    )
    .catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  return await page
    .evaluate(async () => {
      const liveStatus =
        (await window.nestor?.browser?.companion?.getStatus?.()) ?? null;
      const root = document.querySelector("[data-settings-external-browser]");
      if (root) root.scrollIntoView?.({ block: "center" });
      const pill = root?.querySelector("[data-external-browser-status]");
      const feedback = root?.querySelector(
        '[data-testid="external-browser-feedback"]',
      );
      const inUseCount = root
        ? [
            ...root.querySelectorAll(
              'ul[aria-label="Connected browsers"] [data-external-browser-status]',
            ),
          ].filter((el) => /\bIn use\b/i.test(el.textContent || "")).length
        : 0;
      return {
        liveStatus,
        statusPillText: (pill?.textContent || "").trim(),
        feedbackText: (feedback?.textContent || "").trim(),
        inUseCount,
      };
    })
    .catch(() => null);
}

/**
 * W5 — Cross-Machine Orphaned Companion Pin + Live Mock WebSocket Handoff.
 * Always verifies `evaluateExternalBrowserTruth` on Settings › App & device
 * (including read-only on real-profile clones). On synthetic seeds with a live
 * companion relay, seeds an orphaned pin, verifies UI honesty, pairs a live
 * mock WebSocket client, verifies auto-reconciliation sets
 * `pinnedBrowserId === pairedBrowserId` and `pinnedBrowserOnline === true`,
 * and unpairs + restores settings cleanly in `finally`.
 */
async function runW5CompanionOrphanPinAndHandoff({
  page,
  isSyntheticSeed,
  navTo,
  selectSettingsSection,
  closeSettingsModal,
  waitForUiSettled,
  connectStaleCompanionClient,
}) {
  const started = Date.now();
  const assertions = [];
  const failures = [];
  let initialProbe = null;
  let reconciledStatus = null;
  let mockClient = null;
  let pairedBrowserId = null;
  let originalSettings = null;
  const probeDeps = { navTo, selectSettingsSection, waitForUiSettled };

  try {
    initialProbe = await probeSettingsExternalBrowser(page, probeDeps);
    const initialTruthIssues = initialProbe?.liveStatus
      ? evaluateExternalBrowserTruth({
          status: initialProbe.liveStatus,
          statusPillText: initialProbe.statusPillText,
          inUseCount: initialProbe.inUseCount,
          feedbackText: initialProbe.feedbackText,
        })
      : [];
    assertions.push(`initial_ui_truth_issues=${initialTruthIssues.length}`);
    for (const issue of initialTruthIssues) {
      failures.push(`w5:initial_${issue.kind}`);
    }

    if (
      isSyntheticSeed &&
      initialProbe?.liveStatus?.relayRunning &&
      initialProbe?.liveStatus?.relayPort &&
      typeof connectStaleCompanionClient === "function"
    ) {
      try {
        // 1) Seed an orphaned pinnedBrowserId simulating a cross-machine restored DB
        //    via the real preload Settings bridge (`jobs.run("get_settings")` / `jobs.run("patch_settings")`).
        originalSettings = await page
          .evaluate(async () => {
            return (await window.nestor?.jobs?.run?.("get_settings", {})) ?? null;
          })
          .catch(() => null);
        const originalPinnedBrowserId =
          originalSettings?.externalBrowser?.pinnedBrowserId ?? null;

        if (!originalSettings) {
          failures.push("w5:get_settings_returned_null");
        } else {
          const seededOrphanPin = await page
            .evaluate(async () => {
              await window.nestor?.jobs?.run?.("patch_settings", {
                fields: {
                  "externalBrowser.pinnedBrowserId":
                    "dogfood-orphaned-mac-pin-w5",
                },
              });
              return true;
            })
            .catch(() => false);
          if (!seededOrphanPin) {
            failures.push("w5:patch_settings_orphaned_pin_failed");
          }
          await waitForUiSettled(page, { frames: 2 });

          const orphanedProbe = await probeSettingsExternalBrowser(page, probeDeps);
          const orphanedIssues = orphanedProbe?.liveStatus
            ? evaluateExternalBrowserTruth({
                status: orphanedProbe.liveStatus,
                statusPillText: orphanedProbe.statusPillText,
                inUseCount: orphanedProbe.inUseCount,
                feedbackText: orphanedProbe.feedbackText,
              })
            : [];
          assertions.push(`orphaned_pin_ui_truth_issues=${orphanedIssues.length}`);
          for (const issue of orphanedIssues) {
            failures.push(`w5:orphaned_${issue.kind}`);
          }
        }

        // 2) Pair a live mock WebSocket companion client with current healthy buildId
        const startPair = await page.evaluate(async () => {
          return await window.nestor?.browser?.companion?.startPairing?.({});
        });
        const code = startPair?.pairing?.code;
        if (!code) {
          failures.push("w5:start_pairing_returned_no_code");
        } else {
          mockClient = await connectStaleCompanionClient({
            port: initialProbe.liveStatus.relayPort,
            code,
            browserName: "Chrome (Dogfood W5 Healthy)",
            browserFamily: "chrome",
            profileLabel: "Dogfood W5",
            extensionVersion: "1.0.0",
            extensionBuildId:
              initialProbe.liveStatus.expectedExtensionBuildId ||
              "dogfood-w5-healthy",
            capabilities: ["tabs", "script"],
          });
          pairedBrowserId = mockClient.browserId;

          // Poll up to 4s for Settings reconciliation to pin the newly paired browser
          const deadline = Date.now() + 4_000;
          while (Date.now() < deadline) {
            await page.waitForTimeout(100);
            reconciledStatus = await page
              .evaluate(async () => {
                return (
                  (await window.nestor?.browser?.companion?.getStatus?.()) ?? null
                );
              })
              .catch(() => null);
            if (
              reconciledStatus?.pinnedBrowserId === pairedBrowserId &&
              reconciledStatus?.pinnedBrowserOnline === true
            ) {
              break;
            }
          }

          const afterProbe = await probeSettingsExternalBrowser(page, probeDeps);
          const afterIssues = afterProbe?.liveStatus
            ? evaluateExternalBrowserTruth({
                status: afterProbe.liveStatus,
                statusPillText: afterProbe.statusPillText,
                inUseCount: afterProbe.inUseCount,
                feedbackText: afterProbe.feedbackText,
              })
            : [];

          const pinnedMatches =
            reconciledStatus?.pinnedBrowserId === pairedBrowserId &&
            reconciledStatus?.pinnedBrowserOnline === true;
          assertions.push(
            `reconciled_pin=${pinnedMatches}(pinned=${reconciledStatus?.pinnedBrowserId ?? "null"},paired=${pairedBrowserId},online=${Boolean(reconciledStatus?.pinnedBrowserOnline)})`,
          );
          if (!pinnedMatches) {
            failures.push(
              `w5:orphaned_pin_not_reconciled(pinned=${reconciledStatus?.pinnedBrowserId ?? "null"},paired=${pairedBrowserId},online=${Boolean(reconciledStatus?.pinnedBrowserOnline)})`,
            );
          }
          for (const issue of afterIssues) {
            failures.push(`w5:post_pair_${issue.kind}`);
          }
        }
      } finally {
        if (pairedBrowserId) {
          await page
            .evaluate(async (id) => {
              await window.nestor?.browser?.companion?.unpairBrowser?.({
                browserId: id,
              });
            }, pairedBrowserId)
            .catch(() => {});
        }
        await mockClient?.close?.().catch(() => {});
        if (originalSettings) {
          const restorePinnedBrowserId =
            originalSettings?.externalBrowser?.pinnedBrowserId ?? null;
          await page
            .evaluate(async (pinnedBrowserId) => {
              await window.nestor?.jobs?.run?.("patch_settings", {
                fields: { "externalBrowser.pinnedBrowserId": pinnedBrowserId },
              });
            }, restorePinnedBrowserId)
            .catch(() => {});
        }
        await waitForUiSettled(page, { frames: 2 });
      }
    } else if (!isSyntheticSeed) {
      assertions.push("mock_pairing_skipped_on_real_profile");
    }
  } catch (error) {
    failures.push(
      `w5:error(${error instanceof Error ? error.message : String(error)})`,
    );
  } finally {
    if (typeof closeSettingsModal === "function") {
      await closeSettingsModal(page).catch(() => {});
    }
  }

  return {
    workflow: makeWorkflowRecord(
      "w5_companion_orphan_pin_and_handoff",
      "Cross-Machine Orphaned Companion Pin + Live Mock WebSocket Handoff",
      {
        status: failures.length === 0 ? "PASS" : "FAIL",
        skippedOnRealProfile: false,
        durationMs: Date.now() - started,
        detail:
          failures.length === 0
            ? isSyntheticSeed
              ? `Settings external-browser truth clean; orphaned pin reconciled to live mock browser (${pairedBrowserId ?? "n/a"})`
              : "Settings external-browser UI truth verified read-only on real-profile clone"
            : failures.join("; "),
        assertions,
      },
    ),
    externalBrowserProbe: initialProbe,
  };
}

/**
 * W6 — Live SQLite Cross-Screen Truth-Equation Sweep.
 * Queries read-only SQLite + live preload/DOM counts (`data-count` first with
 * text fallback) across Home, Needs you, Shortlisted › Approved, Applications,
 * and Settings, runs `evaluateTruthEquations(...)`, and produces the structured
 * `screenTruthSummary` written to `screen-truth-summary.json`.
 */
async function runW6TruthEquationSweep({
  page,
  dataDir,
  areas,
  navTo,
  waitForUiSettled,
  externalBrowserProbe,
  shortlistedApprovedTabDomCount = null,
  ensureApplicationsAllFilter,
}) {
  const started = Date.now();
  const sqlTruth = readSqlTruthSnapshot(
    dataDir ? path.join(dataDir, "job-finder.sqlite") : null,
  );
  const inScope = (areaId) => !areas || areas.includes(areaId);

  // 1) Collect live authoritative preload state & archived leak check using REAL preload bridges:
  //    - window.nestor.home.summary({ utcOffsetMinutes })
  //    - window.nestor.needsYou.run("needs_you_counts", {}) + window.nestor.needsYou.aiAccount.list()
  //    - window.nestor.needsYou.triage("answer_progress", {})
  //    - window.nestor.tracker.run("list_applications", { limit: 1 }) (counts.ready matches ACTIONABLE_READY_APPLICATION)
  //    - window.nestor.resumes.run("list_shortlisted", { stage: "resume", limit: 200 })
  const preloadState = await page
    .evaluate(async (archivedJobIds) => {
      const utcOffsetMinutes = -new Date().getTimezoneOffset();
      const [
        homeSummary,
        nyCounts,
        aiAccountNeeds,
        answerProgress,
        trackerPage,
        approvedList,
      ] = await Promise.all([
        window.nestor?.home
          ?.summary?.({ utcOffsetMinutes })
          .catch(() => null),
        window.nestor?.needsYou
          ?.run?.("needs_you_counts", {})
          .catch(() => null),
        window.nestor?.needsYou?.aiAccount
          ?.list?.()
          .catch(() => []),
        window.nestor?.needsYou
          ?.triage?.("answer_progress", {})
          .catch(() => null),
        window.nestor?.tracker
          ?.run?.("list_applications", { limit: 1 })
          .catch(() => null),
        window.nestor?.resumes
          ?.run?.("list_shortlisted", { stage: "resume", limit: 200 })
          .catch(() => null),
      ]);

      const archivedSet = new Set(
        Array.isArray(archivedJobIds) ? archivedJobIds.map(Number) : [],
      );
      const leakedAnswerProgressIds = Array.isArray(answerProgress)
        ? answerProgress
            .map((r) => Number(r?.jobId))
            .filter((id) => archivedSet.has(id))
        : [];

      // Exact mirror of `useNeedsYouCount()` (`needsYouWorkload(counts).total + aiAccount.length`)
      let sqlActionableNeedsYouCount = null;
      if (nyCounts && typeof nyCounts === "object") {
        const parked = Number(nyCounts.parked ?? 0);
        const activeTasks =
          Number(nyCounts.question ?? 0) +
          Number(nyCounts.sign_in ?? 0) +
          Number(nyCounts.captcha ?? 0) +
          Number(nyCounts.mfa ?? 0) +
          Number(nyCounts.other ?? 0) -
          parked;
        const cards =
          typeof nyCounts.cards === "number" ? nyCounts.cards : activeTasks;
        const appActions = Number(nyCounts.applicationActions ?? 0);
        const siteSteps = Array.isArray(nyCounts.siteProfileSteps)
          ? nyCounts.siteProfileSteps.length
          : 0;
        const aiAccountCount = Array.isArray(aiAccountNeeds)
          ? aiAccountNeeds.length
          : 0;
        sqlActionableNeedsYouCount = cards + appActions + siteSteps + aiAccountCount;
      }

      return {
        homeSummary,
        sqlActionableNeedsYouCount,
        leakedAnswerProgressIds,
        applicationsReadyTotal:
          typeof trackerPage?.counts?.ready === "number"
            ? trackerPage.counts.ready
            : null,
        shortlistedApprovedTotal:
          typeof approvedList?.total === "number"
            ? approvedList.total
            : Array.isArray(approvedList?.rows)
              ? approvedList.rows.length
              : null,
        shortlistedApprovedBulkReadyCount:
          typeof approvedList?.bulkApplyReadyWithoutEmployerBlockersCount ===
          "number"
            ? approvedList.bulkApplyReadyWithoutEmployerBlockersCount
            : typeof approvedList?.bulkApplyReadyCount === "number"
              ? approvedList.bulkApplyReadyCount
              : null,
      };
    }, sqlTruth.sqlArchivedTrackerJobIds)
    .catch(() => ({
      homeSummary: null,
      sqlActionableNeedsYouCount: null,
      leakedAnswerProgressIds: [],
      applicationsReadyTotal: null,
      shortlistedApprovedTotal: null,
      shortlistedApprovedBulkReadyCount: null,
    }));

  // 2) Observe live DOM on Home (prefer `data-home-step-id` + `data-count`,
  //    which works even inside a collapsed `<Disclosure>`).
  let homeDom = {
    visited: false,
    applyWorkingDisplayed: null,
    readyToApplyDisplayed: null,
    needsApprovalDomCount: null,
    primaryButtonText: null,
  };
  if (inScope("home") || !areas) {
    await navTo(page, "Home").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    homeDom = await page
      .evaluate(() => {
        const activeMain = [...document.querySelectorAll("main")].find(
          (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
        );
        const readStepDataCount = (stepIds) => {
          if (!activeMain) return null;
          for (const id of stepIds) {
            const el = [
              ...activeMain.querySelectorAll(
                `[data-home-step-id="${id}"][data-count]`,
              ),
            ].find((node) => !node.closest('[data-kept-route="hidden"], [inert]'));
            if (el) {
              const raw = (el.getAttribute("data-count") || "").trim();
              if (/^\d+$/.test(raw)) return Number(raw);
            }
          }
          return null;
        };
        const text = (activeMain?.innerText || "").trim();
        const workingMatch = text.match(
          /Apply is working on\s+(\d[\d,]*)\s+applications?/i,
        );
        const applyStepCount = readStepDataCount(["apply"]);
        const readyMatch = (activeMain?.textContent || text).match(
          /Apply to\s+(\d[\d,]*)\s+approved\s+jobs?/i,
        );
        const needsApprovalDomCount = readStepDataCount([
          "shortlisted-needs-approval",
          "needs-approval",
        ]);
        const primaryBtn = activeMain?.querySelector(
          'button[data-variant="primary"], button[class*="bg-primary"]',
        );
        return {
          visited: true,
          applyWorkingDisplayed: workingMatch
            ? Number(workingMatch[1].replaceAll(",", ""))
            : 0,
          readyToApplyDisplayed:
            applyStepCount !== null
              ? applyStepCount
              : readyMatch
                ? Number(readyMatch[1].replaceAll(",", ""))
                : null,
          needsApprovalDomCount,
          primaryButtonText: primaryBtn
            ? (primaryBtn.textContent || "").trim().slice(0, 80)
            : null,
        };
      })
      .catch(() => homeDom);
  }

  // 3) Observe live Header Needs you badge (`[data-testid="header-needs-you-badge"][data-count]`)
  //    + Needs you Workbench count
  const headerCounts = await readHeaderAndScreenCounts(page);
  let needsYouWorkbenchCount = null;
  let needsYouVisited = false;
  if (inScope("needs-you") || !areas) {
    await navTo(page, "Needs you").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    await waitForShownCount(page, WORKBENCH_TAB);
    needsYouVisited = true;
    needsYouWorkbenchCount = await page
      .evaluate(() => {
        const isVis = (el) =>
          Boolean(
            el &&
              !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          );
        const tab = [
          ...document.querySelectorAll(
            'main [role="radio"], main [role="tab"], main button',
          ),
        ].find(
          (b) =>
            isVis(b) &&
            /^Workbench(?:\s|\d|$)/i.test((b.textContent || "").trim()),
        );
        if (!tab) return null;
        const dataCount =
          tab.getAttribute("data-count") ??
          tab.querySelector("[data-count]")?.getAttribute("data-count");
        if (dataCount && /^\d+$/.test(dataCount.trim())) {
          return Number(dataCount.trim());
        }
        const m = (tab.textContent || "").trim().match(/(\d[\d,]*)/);
        return m ? Number(m[1].replaceAll(",", "")) : 0;
      })
      .catch(() => null);
  }

  // 4) Observe Applications Ready stage chip via `[data-stage-count="ready"][data-count]`
  let applicationsReadyDomCount = null;
  let applicationsVisited = false;
  if (inScope("applications") || !areas) {
    await navTo(page, "Applications").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    await ensureApplicationsAllFilter(page).catch(() => {});
    // The chips read their numbers together; a stage with none has no chip.
    await waitForShownCount(page, { selector: "main [data-stage-count]" });
    applicationsVisited = true;
    applicationsReadyDomCount = await page
      .evaluate(() => {
        const isVis = (el) =>
          Boolean(
            el &&
              !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          );
        const directChip = [
          ...document.querySelectorAll('main [data-stage-count="ready"]'),
        ].find(isVis);
        const chip =
          directChip ??
          [...document.querySelectorAll("main button")].find(
            (b) =>
              isVis(b) &&
              /^Ready(?:\s+to\s+send)?(?:\s|\d|$)/i.test(
                (b.textContent || "").trim(),
              ),
          );
        if (!chip) return null;
        const dataCount =
          chip.getAttribute("data-count") ??
          chip.querySelector("[data-count]")?.getAttribute("data-count");
        if (dataCount && /^\d+$/.test(dataCount.trim())) {
          return Number(dataCount.trim());
        }
        const m = (chip.textContent || "").trim().match(/(\d[\d,]*)/);
        return m ? Number(m[1].replaceAll(",", "")) : 0;
      })
      .catch(() => null);
  }

  const homeSummary = preloadState.homeSummary;
  // Where each application stands is W7's to check, by id and against the
  // seed. This sweep keeps the counts that are not a status.
  const homeReadyToApply =
    typeof homeSummary?.readyToApply === "number"
      ? homeSummary.readyToApply
      : homeDom.readyToApplyDisplayed;

  const externalBrowserIssues = externalBrowserProbe?.liveStatus
    ? evaluateExternalBrowserTruth({
        status: externalBrowserProbe.liveStatus,
        statusPillText: externalBrowserProbe.statusPillText,
        inUseCount: externalBrowserProbe.inUseCount,
        feedbackText: externalBrowserProbe.feedbackText,
      })
    : [];

  const domParityChecks = [];
  if (homeDom.visited && typeof homeSummary?.readyToApply === "number") {
    domParityChecks.push({
      metric: "homeApplyStepDataCount",
      domCount: homeDom.readyToApplyDisplayed,
      preloadCount: homeSummary.readyToApply,
      requireWhenPositive: true,
    });
  }
  if (
    applicationsVisited &&
    typeof preloadState.applicationsReadyTotal === "number"
  ) {
    domParityChecks.push({
      metric: "applicationsReadyStageDataCount",
      domCount: applicationsReadyDomCount,
      preloadCount: preloadState.applicationsReadyTotal,
      requireWhenPositive: true,
    });
  }
  if (
    shortlistedApprovedTabDomCount !== null &&
    typeof preloadState.shortlistedApprovedTotal === "number"
  ) {
    domParityChecks.push({
      metric: "shortlistedApprovedTabDataCount",
      domCount: shortlistedApprovedTabDomCount,
      preloadCount: preloadState.shortlistedApprovedTotal,
      requireWhenPositive: true,
    });
  }

  const skipMetrics = [];
  if (!needsYouVisited) skipMetrics.push("needsYouWorkbenchCount");

  const truthSnapshot = {
    headerNeedsYouBadge: headerCounts.headerNeedsYouBadge,
    needsYouWorkbenchCount: needsYouVisited ? needsYouWorkbenchCount : undefined,
    sqlActionableNeedsYouCount: preloadState.sqlActionableNeedsYouCount,

    homeReadyToApply,
    sqlBulkApplyReadyApprovedCount:
      typeof sqlTruth.sqlBulkApplyReadyUnblockedCount === "number"
        ? sqlTruth.sqlBulkApplyReadyUnblockedCount
        : sqlTruth.sqlBulkApplyReadyApprovedCount,
    shortlistedApprovedBulkReadyCount:
      preloadState.shortlistedApprovedBulkReadyCount,

    archivedLeakedNeedsYouCount: preloadState.leakedAnswerProgressIds.length,
    externalBrowserTruthIssues: externalBrowserIssues,
    domParityChecks,
    skipMetrics,
  };

  const evaluation = evaluateTruthEquations(truthSnapshot);

  const screenTruthSummary = {
    generatedAt: new Date().toISOString(),
    ok: evaluation.ok,
    checkedEquations: evaluation.checkedEquations,
    missingObservations: evaluation.missingObservations,
    issues: evaluation.issues,
    sqlite: {
      available: sqlTruth.available,
      bulkApplyReadyApprovedCount:
        typeof sqlTruth.sqlBulkApplyReadyUnblockedCount === "number"
          ? sqlTruth.sqlBulkApplyReadyUnblockedCount
          : sqlTruth.sqlBulkApplyReadyApprovedCount,
      bulkApplyReadyApprovedTotalIncludingBlocked:
        sqlTruth.sqlBulkApplyReadyApprovedCount,
      openNeedsYouTaskCount: sqlTruth.sqlOpenNeedsYouTaskCount,
      needsApprovalCount: sqlTruth.sqlNeedsApprovalCount,
      archivedTrackerJobCount: sqlTruth.sqlArchivedTrackerJobIds.length,
      archivedAnswerRunJobCount: sqlTruth.sqlArchivedAnswerRunJobIds.length,
    },
    screens: {
      header: {
        needsYouBadge: headerCounts.headerNeedsYouBadge,
        shortlistedNavCount: headerCounts.shortlistedNavCount,
      },
      home: {
        visited: homeDom.visited,
        applyWorkingDisplayed: homeDom.applyWorkingDisplayed,
        lanes: homeSummary?.applications?.lanes ?? null,
        readyToApply: homeReadyToApply,
        readyToApplyDisplayed: homeDom.readyToApplyDisplayed,
        primaryButtonText: homeDom.primaryButtonText,
      },
      needsYou: {
        visited: needsYouVisited,
        workbenchCount: needsYouWorkbenchCount,
        authoritativeCount: preloadState.sqlActionableNeedsYouCount,
        archivedLeakedIds: preloadState.leakedAnswerProgressIds,
      },
      shortlistedApproved: {
        bulkReadyCount: preloadState.shortlistedApprovedBulkReadyCount,
      },
      applications: {
        visited: applicationsVisited,
        readyPreloadCount: preloadState.applicationsReadyTotal,
        readyDomCount: applicationsReadyDomCount,
      },
      settingsExternalBrowser: externalBrowserProbe
        ? {
            pinnedBrowserId:
              externalBrowserProbe.liveStatus?.pinnedBrowserId ?? null,
            pinnedBrowserOnline: Boolean(
              externalBrowserProbe.liveStatus?.pinnedBrowserOnline,
            ),
            pairedBrowserCount: Array.isArray(
              externalBrowserProbe.liveStatus?.pairedBrowsers,
            )
              ? externalBrowserProbe.liveStatus.pairedBrowsers.length
              : 0,
            statusPillText: externalBrowserProbe.statusPillText,
            inUseCount: externalBrowserProbe.inUseCount,
            feedbackText: externalBrowserProbe.feedbackText,
            truthIssues: externalBrowserIssues,
          }
        : null,
    },
  };

  return {
    workflow: makeWorkflowRecord(
      "w6_sqlite_cross_screen_truth_sweep",
      "SQLite Cross-Screen Truth-Equation Sweep",
      {
        status: evaluation.ok ? "PASS" : "FAIL",
        skippedOnRealProfile: false,
        durationMs: Date.now() - started,
        detail: evaluation.ok
          ? `0 truth-equation issues across ${evaluation.checkedEquations.length} equations (needsYou=${headerCounts.headerNeedsYouBadge ?? "n/a"}, readyToApply=${homeReadyToApply ?? "n/a"}, appsReady=${preloadState.applicationsReadyTotal ?? applicationsReadyDomCount ?? "n/a"})`
          : `${evaluation.issues.length} truth issue(s): ${evaluation.issues.map((i) => i.kind).join(", ")}`,
        assertions: evaluation.checkedEquations,
        extra: {
          missingObservations: evaluation.missingObservations,
          issues: evaluation.issues,
        },
      },
    ),
    screenTruthSummary,
  };
}

/**
 * Gate W entry point (`gate_w_human_workflows`).
 * Executes real Playwright click-through human journeys W1–W6 on BOTH synthetic
 * seeds AND disposable real-profile clones (`--data`), returning the registered
 * gate result plus `screenTruthSummary` and `workflows` for `episodic-coverage.json`.
 */
export async function runGateW_HumanWorkflows({
  page,
  dataDir,
  isSyntheticSeed = true,
  seedInfo = null,
  areas = null,
  navTo,
  selectSettingsSection,
  closeSettingsModal,
  waitForUiSettled: providedWaitForUiSettled,
  ensureApplicationsAllFilter,
  ensureShortlistedPopulatedTab,
  exitListSelectModeIfActive,
  connectStaleCompanionClient,
  makeGateResult,
}) {
  const waitForUiSettled =
    typeof providedWaitForUiSettled === "function"
      ? providedWaitForUiSettled
      : async (p) => {
          await p
            .evaluate(
              () =>
                new Promise((resolve) =>
                  requestAnimationFrame(() => requestAnimationFrame(resolve)),
                ),
            )
            .catch(() => {});
        };
  const inScope = (areaIds) =>
    !Array.isArray(areas) ||
    areas.length === 0 ||
    areaIds.some((id) => areas.includes(id));

  const workflows = [];
  let externalBrowserProbe = null;
  let shortlistedApprovedTabDomCount = null;
  let screenTruthSummary = null;

  try {
    const sqlTruth = readSqlTruthSnapshot(
      dataDir ? path.join(dataDir, "job-finder.sqlite") : null,
    );

    if (inScope(["shortlisted", "home"])) {
      const w1Record = await runW1ShortlistedApprovedBulkParity({
        page,
        sqlTruth,
        seedInfo,
        navTo,
        waitForUiSettled,
        exitListSelectModeIfActive,
      });
      workflows.push(w1Record);
      if (typeof w1Record?.extra?.approvedTabDomCount === "number") {
        shortlistedApprovedTabDomCount = w1Record.extra.approvedTabDomCount;
      }
    }

    if (inScope(["needs-you", "applications"])) {
      workflows.push(
        await runW2ArchiveDeepLinkNoResurrection({
          page,
          isSyntheticSeed,
          seedInfo,
          navTo,
          waitForUiSettled,
          ensureApplicationsAllFilter,
        }),
      );
    }

    if (inScope(["find-jobs", "shortlisted", "applications", "home"])) {
      workflows.push(
        await runW3DirtyKeptAliveDeepLinkStress({
          page,
          areas,
          navTo,
          waitForUiSettled,
          ensureApplicationsAllFilter,
          ensureShortlistedPopulatedTab,
        }),
      );
    }

    if (inScope(["schedule"])) {
      workflows.push(
        await runW4AssessmentStatusNotesSave({
          page,
          isSyntheticSeed,
          seedInfo,
          navTo,
          waitForUiSettled,
        }),
      );
    }

    if (inScope(["settings"])) {
      const w5 = await runW5CompanionOrphanPinAndHandoff({
        page,
        isSyntheticSeed,
        navTo,
        selectSettingsSection,
        closeSettingsModal,
        waitForUiSettled,
        connectStaleCompanionClient,
      });
      workflows.push(w5.workflow);
      externalBrowserProbe = w5.externalBrowserProbe;
    }

    if (
      inScope([
        "home",
        "shortlisted",
        "needs-you",
        "applications",
        "schedule",
        "settings",
        "find-jobs",
      ])
    ) {
      const w6 = await runW6TruthEquationSweep({
        page,
        dataDir,
        areas,
        navTo,
        waitForUiSettled,
        externalBrowserProbe,
        shortlistedApprovedTabDomCount,
        ensureApplicationsAllFilter,
      });
      workflows.push(w6.workflow);
      screenTruthSummary = w6.screenTruthSummary;
    }

    if (inScope(["home", "shortlisted", "needs-you", "applications", "find-jobs"])) {
      const status = {
        page,
        dataDir,
        seedInfo,
        navTo,
        waitForUiSettled,
        ensureApplicationsAllFilter,
      };
      const w7 = await runW7OneStatusOnEveryScreen(status);
      workflows.push(w7.workflow);
      if (screenTruthSummary) {
        screenTruthSummary.statusRule = w7.statusTruth;
        if (w7.workflow.status === "FAIL") screenTruthSummary.ok = false;
      }
      workflows.push(await runW8ArchiveEverythingAndRestore(status));
    }

    const executed = workflows.filter((w) => w.status !== "SKIPPED");
    const failed = workflows.filter((w) => w.status === "FAIL");
    const passed = executed.length > 0 && failed.length === 0;
    const status =
      executed.length === 0 ? "UNEXERCISED" : passed ? "PASS" : "FAIL";

    const gateResult = makeGateResult("gate_w_human_workflows", {
      status,
      required: true,
      metric: {
        isSyntheticSeed,
        executedCount: executed.length,
        passedCount: workflows.filter((w) => w.status === "PASS").length,
        failedCount: failed.length,
        skippedCount: workflows.filter((w) => w.status === "SKIPPED").length,
        workflows: workflows.map((w) => ({
          id: w.id,
          status: w.status,
          skippedOnRealProfile: w.skippedOnRealProfile,
          durationMs: w.durationMs,
          detail: w.detail,
        })),
      },
      threshold:
        "Real click-through human journeys (W1 Approved bulk parity, W2 Archive deep-link/no resurrection, W3 Dirty kept-alive filter deep-link, W4 Schedule status+notes save, W5 Orphaned companion pin reconciliation & Settings truth, W6 SQLite cross-screen truth equations, W7 one status on every screen by id, W8 archive everything and restore) pass on synthetic and disposable real-profile clones with zero missing UI observations",
      detail:
        failed.length === 0
          ? `${executed.length} workflow(s) passed${workflows.some((w) => w.status === "SKIPPED") ? ` (${workflows.filter((w) => w.status === "SKIPPED").length} synthetic-only skipped)` : ""}: ${workflows.map((w) => `${w.id}=${w.status}`).join(", ")}`
          : `${failed.length} workflow(s) failed: ${failed.map((w) => `${w.id}(${w.detail})`).join(" | ")}`,
    });

    return {
      results: [gateResult],
      workflows,
      screenTruthSummary,
    };
  } catch (error) {
    return {
      results: [
        makeGateResult("gate_w_human_workflows", {
          status: "HARNESS_ERROR",
          required: true,
          metric: { workflows },
          threshold: "Gate W human workflow journeys",
          detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
        }),
      ],
      workflows,
      screenTruthSummary,
    };
  } finally {
    // Restore clean default browsing state after Gate W so downstream visual
    // evidence captures and the 30fps smoothness clip never inherit W1/W3
    // test filters, Approved/Original PDF tabs, or stale selections.
    if (inScope(["find-jobs"])) {
      await navTo(page, "Find jobs").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const foundTab = page
        .locator('main [role="tab"]:visible, main [role="radio"]:visible, main button:visible')
        .filter({ hasText: /^Found(?:\s|\d|$)/i })
        .first();
      if ((await foundTab.count().catch(() => 0)) > 0) {
        await foundTab.click({ timeout: 2_500 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      const clearCompany = page
        .locator('main [data-company-filter-bar] button:visible')
        .first();
      if ((await clearCompany.count().catch(() => 0)) > 0) {
        await clearCompany.click({ timeout: 2_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      const searchBox = page
        .locator('main input[type="search"]:visible, main input[placeholder*="Find a job" i]:visible')
        .first();
      if ((await searchBox.count().catch(() => 0)) > 0) {
        const val = await searchBox.inputValue().catch(() => "");
        if (val) {
          await searchBox.fill("").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
    }
    if (inScope(["shortlisted"])) {
      await navTo(page, "Shortlisted").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await exitListSelectModeIfActive(page).catch(() => {});
      const toReviewTab = page
        .locator('main [data-tab-count="to_review"]:visible, main [role="tab"]:visible, main [role="radio"]:visible, main button:visible')
        .filter({ hasText: /^To review(?:\s|\d|$)/i })
        .first();
      if ((await toReviewTab.count().catch(() => 0)) > 0) {
        const rawCount = await toReviewTab.getAttribute("data-count").catch(() => null);
        const tabText = (await toReviewTab.innerText().catch(() => "")).trim();
        const hasToReview =
          (rawCount && Number(rawCount) > 0) ||
          /\b[1-9]\d*/.test(tabText);
        if (hasToReview) {
          await toReviewTab.click({ timeout: 2_500 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
      const resumeModeBtn = page
        .locator('main [role="radio"]:visible, main [role="tab"]:visible, main button:visible')
        .filter({ hasText: /^Resume$/i })
        .first();
      if ((await resumeModeBtn.count().catch(() => 0)) > 0) {
        await resumeModeBtn.click({ timeout: 2_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
    }
    if (inScope(["applications"])) {
      await navTo(page, "Applications").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await ensureApplicationsAllFilter(page).catch(() => {});
    }
  }
}
