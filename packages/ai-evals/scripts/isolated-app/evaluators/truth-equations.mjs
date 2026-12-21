// Pure Cross-Screen Truth-Equation Sweeper & Read-Only SQLite Truth Reader.
// Offline QA sensors only — never runtime product vetoes (ADR 0079).
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const isFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value);

// Verbatim constants from packages/db/src/job-store/application-schema.ts,
// packages/contracts/src/applications.ts, packages/contracts/src/activity.ts,
// and packages/contracts/src/ai-access.ts.
const STOPPED_WITHOUT_RECORDED_REASON =
  "Stopped before submitting (reason not recorded in earlier build).";
const APPLICATION_NOT_SENT_BY_PERSON =
  "You reported that this application was not sent.";
const AGGRESSIVE_APPROVAL_REQUIRED_ERROR =
  "Approve the current Aggressive resume draft before applying or sending.";
const APPLY_ENDED_WITHOUT_REASON =
  "Apply ended this run without sending, and the model gave no reason.";
const APPLICATION_STOP_REASONS = [
  "You stopped Apply on this application.",
  "The assistant stopped Apply on this application from chat.",
  "You stopped the daily run while this application was queued or in progress.",
];

const AI_ACCESS_STEPS = {
  funding:
    "Your AI account has run out of credit, so the AI could not do this and nothing was changed. Top it up from Needs you.",
  authentication:
    "The AI service did not accept Nestor's API key, so the AI could not do this and nothing was changed. Fix the key from Needs you.",
  permission:
    "The AI service refused this API key access to the model, so the AI could not do this and nothing was changed. Give the key access from Needs you.",
  route:
    "The selected AI model or endpoint is unavailable. Open Settings > AI to test a different model, such as deepseek-v4.1-flash on OpenCode Go or muse-ember-1.1 on the Meta Model API.",
};

const KNOWN_AI_ACCESS_MESSAGES = [
  `${AI_ACCESS_STEPS.funding} Nestor picks this up again by itself once the AI answers.`,
  `${AI_ACCESS_STEPS.authentication} Nestor picks this up again by itself once the AI answers.`,
  `${AI_ACCESS_STEPS.permission} Nestor picks this up again by itself once the AI answers.`,
  `${AI_ACCESS_STEPS.route} Nestor picks this up again by itself once the AI answers.`,
  "No AI model is configured. Choose a provider and enter its API key in Settings > AI.",
  "No AI model is available right now.",
  "Nestor's AI service is paused, so nothing was changed. Your work continues by itself when it is back.",
  "The AI service is unavailable right now. Nothing was changed. Try again after the service is restored.",
  "The AI service no longer serves the selected model or route (HTTP 404), so the AI could not do this and nothing was changed. Open Settings > AI to switch in one click to paid muse-ember-1.1 (Meta Model API) or deepseek-v4.1-flash (OpenCode Zen, OpenCode Go, or OpenRouter). Nestor picks this up again by itself once the AI answers.",
  "The AI service no longer serves the selected model or route (HTTP 404), so the AI could not do this and nothing was changed. Choose an available model in Settings > AI, such as muse-ember-1.1 or deepseek-v4.1-flash. Nestor picks this up again by itself once the AI answers.",
];

function isAiProviderAccessMessage(text) {
  if (typeof text !== "string" || !text) return false;
  const value = text.trim();
  return KNOWN_AI_ACCESS_MESSAGES.some(
    (message) =>
      value === message ||
      value.endsWith(`: ${message}`) ||
      value.endsWith(`\n${message}`),
  );
}

const sqlQuote = (value) => `'${String(value).replaceAll("'", "''")}'`;

/**
 * External-browser honesty guard (`D3`, `T2`): Settings › App & device must
 * never display a green "Connected · <browser>" pill or an "In use" badge when
 * the backend's `pinnedBrowserId` is missing/orphaned or offline, nor keep a
 * stale "Opening <browser>…" feedback line once the pinned browser is online.
 */
export function evaluateExternalBrowserTruth({
  status = null,
  statusPillText = "",
  inUseCount = 0,
  feedbackText = "",
} = {}) {
  const issues = [];
  if (!status || typeof status !== "object") return issues;
  const paired = Array.isArray(status.pairedBrowsers)
    ? status.pairedBrowsers
    : [];
  const pinnedExists = Boolean(
    status.pinnedBrowserId &&
      paired.some((b) => b && b.id === status.pinnedBrowserId),
  );
  const pinnedOnline = Boolean(pinnedExists && status.pinnedBrowserOnline);
  const pill = String(statusPillText || "").trim();
  const claimsConnectedBrowser =
    /^Connected\s*·/i.test(pill) && !/choose a browser/i.test(pill);

  if (claimsConnectedBrowser && !pinnedOnline) {
    issues.push({
      kind: "settings_claims_connected_while_pinned_offline_or_orphaned",
      rule: "D3/T2",
    });
  }
  if (Number(inUseCount) > 0 && !pinnedExists) {
    issues.push({
      kind: "settings_claims_in_use_for_unpinned_or_orphaned_browser",
      rule: "D3/T2",
    });
  } else if (Number(inUseCount) > 0 && !pinnedOnline) {
    issues.push({
      kind: "settings_claims_in_use_while_pinned_offline",
      rule: "D3/T2",
    });
  }
  if (pinnedOnline && /^Opening\s+/i.test(String(feedbackText || "").trim())) {
    issues.push({
      kind: "settings_stale_opening_feedback_while_connected",
      rule: "D3/T2",
    });
  }
  return issues;
}

/**
 * Pure algebraic cross-screen truth-equation evaluator.
 *
 * NEVER silently passes on missing UI observations: whenever a tracked SQLite
 * or authoritative count is > 0 and the corresponding UI observation is `null`
 * (not found in DOM) or missing (`undefined` when not explicitly skipped), emits
 * a deterministic `missing_ui_observation:<metric>` failure.
 */
export function evaluateTruthEquations(snapshot = {}) {
  const {
    headerNeedsYouBadge = undefined,
    needsYouWorkbenchCount = undefined,
    sqlActionableNeedsYouCount = undefined,

    homeApplyWorking = undefined,
    homeApplyWorkingDisplayed = undefined,
    sqlActiveInFlight = undefined,
    homeWaitingNeedsYou = undefined,
    homeWaitingReady = undefined,
    homeWaitingResumeApproval = undefined,

    homeReadyToApply = undefined,
    sqlBulkApplyReadyApprovedCount = undefined,
    shortlistedApprovedBulkReadyCount = undefined,

    applicationsReadyCount = undefined,
    sqlActionableReadyApplicationsCount = undefined,

    archivedLeakedNeedsYouCount = undefined,

    externalBrowserTruthIssues = undefined,
    externalBrowser = undefined,

    domParityChecks = undefined,

    skipMetrics = [],
  } = snapshot ?? {};

  const skip = new Set(Array.isArray(skipMetrics) ? skipMetrics : []);
  const issues = [];
  const checkedEquations = [];
  const missingObservations = [];

  const pushMissing = (metric, expectedCount, detail) => {
    missingObservations.push(metric);
    issues.push({
      kind: `missing_ui_observation:${metric}`,
      rule: "D3/T2",
      metric,
      expectedCount,
      detail,
    });
  };

  // 1) Needs you coherence:
  //    headerNeedsYouBadge === needsYouWorkbenchCount === sqlActionableNeedsYouCount
  if (
    sqlActionableNeedsYouCount !== undefined ||
    headerNeedsYouBadge !== undefined ||
    needsYouWorkbenchCount !== undefined
  ) {
    checkedEquations.push("needs_you_coherence");
    if (
      isFiniteNumber(sqlActionableNeedsYouCount) &&
      sqlActionableNeedsYouCount > 0
    ) {
      if (
        headerNeedsYouBadge === null ||
        (headerNeedsYouBadge === undefined && !skip.has("headerNeedsYouBadge"))
      ) {
        pushMissing(
          "headerNeedsYouBadge",
          sqlActionableNeedsYouCount,
          `SQLite reports ${sqlActionableNeedsYouCount} actionable Needs you item(s), but header badge observed ${String(headerNeedsYouBadge)}`,
        );
      }
      if (
        needsYouWorkbenchCount === null ||
        (needsYouWorkbenchCount === undefined &&
          !skip.has("needsYouWorkbenchCount"))
      ) {
        pushMissing(
          "needsYouWorkbenchCount",
          sqlActionableNeedsYouCount,
          `SQLite reports ${sqlActionableNeedsYouCount} actionable Needs you item(s), but Workbench count observed ${String(needsYouWorkbenchCount)}`,
        );
      }
    }
    if (
      isFiniteNumber(headerNeedsYouBadge) &&
      isFiniteNumber(needsYouWorkbenchCount) &&
      headerNeedsYouBadge !== needsYouWorkbenchCount
    ) {
      issues.push({
        kind: "needs_you_badge_vs_workbench_mismatch",
        rule: "D3/T2",
        headerNeedsYouBadge,
        needsYouWorkbenchCount,
      });
    }
    if (isFiniteNumber(sqlActionableNeedsYouCount)) {
      if (
        isFiniteNumber(headerNeedsYouBadge) &&
        headerNeedsYouBadge !== sqlActionableNeedsYouCount
      ) {
        issues.push({
          kind: "needs_you_badge_vs_sqlite_mismatch",
          rule: "D3/T2",
          headerNeedsYouBadge,
          sqlActionableNeedsYouCount,
        });
      }
      if (
        isFiniteNumber(needsYouWorkbenchCount) &&
        needsYouWorkbenchCount !== sqlActionableNeedsYouCount
      ) {
        issues.push({
          kind: "needs_you_workbench_vs_sqlite_mismatch",
          rule: "D3/T2",
          needsYouWorkbenchCount,
          sqlActionableNeedsYouCount,
        });
      }
    }
  }

  // 2) Home Apply working coherence (zero ghost "Apply is working"):
  //    homeApplyWorking === sqlActiveInFlight + homeWaitingNeedsYou + homeWaitingReady + homeWaitingResumeApproval
  if (
    homeApplyWorking !== undefined ||
    homeApplyWorkingDisplayed !== undefined ||
    sqlActiveInFlight !== undefined ||
    homeWaitingNeedsYou !== undefined ||
    homeWaitingResumeApproval !== undefined
  ) {
    checkedEquations.push("home_apply_working_coherence");
    const waitingNeedsYou = isFiniteNumber(homeWaitingNeedsYou)
      ? homeWaitingNeedsYou
      : 0;
    const waitingReady = isFiniteNumber(homeWaitingReady)
      ? homeWaitingReady
      : 0;
    const waitingResumeApproval = isFiniteNumber(homeWaitingResumeApproval)
      ? homeWaitingResumeApproval
      : 0;
    const activeInFlight = isFiniteNumber(sqlActiveInFlight)
      ? sqlActiveInFlight
      : 0;
    const expectedHomeApplyWorking =
      activeInFlight + waitingNeedsYou + waitingReady + waitingResumeApproval;

    if (
      expectedHomeApplyWorking > 0 &&
      (homeApplyWorking === null ||
        (homeApplyWorking === undefined && !skip.has("homeApplyWorking")))
    ) {
      pushMissing(
        "homeApplyWorking",
        expectedHomeApplyWorking,
        `Expected homeApplyWorking=${expectedHomeApplyWorking}, but Home observed ${String(homeApplyWorking)}`,
      );
    }
    if (
      isFiniteNumber(homeApplyWorking) &&
      homeApplyWorking > 0 &&
      homeWaitingNeedsYou === null
    ) {
      pushMissing(
        "homeWaitingNeedsYou",
        homeApplyWorking,
        "homeWaitingNeedsYou observed null while homeApplyWorking > 0",
      );
    }
    if (
      isFiniteNumber(homeApplyWorking) &&
      homeApplyWorking > 0 &&
      homeWaitingReady === null
    ) {
      pushMissing(
        "homeWaitingReady",
        homeApplyWorking,
        "homeWaitingReady observed null while homeApplyWorking > 0",
      );
    }
    if (
      isFiniteNumber(homeApplyWorking) &&
      homeApplyWorking > 0 &&
      homeWaitingResumeApproval === null
    ) {
      pushMissing(
        "homeWaitingResumeApproval",
        homeApplyWorking,
        "homeWaitingResumeApproval observed null while homeApplyWorking > 0",
      );
    }

    if (isFiniteNumber(homeApplyWorking) && isFiniteNumber(sqlActiveInFlight)) {
      if (homeApplyWorking !== expectedHomeApplyWorking) {
        const isGhost =
          sqlActiveInFlight === 0 &&
          homeApplyWorking > expectedHomeApplyWorking;
        issues.push({
          kind: isGhost
            ? "ghost_home_apply_working"
            : "home_apply_working_equation_mismatch",
          rule: "D3/T2/C3",
          homeApplyWorking,
          expectedHomeApplyWorking,
          sqlActiveInFlight,
          homeWaitingNeedsYou: waitingNeedsYou,
          homeWaitingReady: waitingReady,
          homeWaitingResumeApproval: waitingResumeApproval,
          ghostDelta: homeApplyWorking - expectedHomeApplyWorking,
        });
      }
    }

    if (
      isFiniteNumber(homeApplyWorkingDisplayed) &&
      isFiniteNumber(sqlActiveInFlight) &&
      homeApplyWorkingDisplayed !== sqlActiveInFlight
    ) {
      const isGhostCopy =
        sqlActiveInFlight === 0 && homeApplyWorkingDisplayed > 0;
      issues.push({
        kind: isGhostCopy
          ? "ghost_home_apply_working_copy"
          : "home_apply_working_copy_vs_sqlite_mismatch",
        rule: "D3/T2/C3",
        homeApplyWorkingDisplayed,
        sqlActiveInFlight,
      });
    }
  }

  // 3) Home readyToApply === sqlBulkApplyReadyApprovedCount === shortlistedApprovedBulkReadyCount
  if (
    homeReadyToApply !== undefined ||
    sqlBulkApplyReadyApprovedCount !== undefined ||
    shortlistedApprovedBulkReadyCount !== undefined
  ) {
    checkedEquations.push("home_ready_to_apply_coherence");
    if (
      isFiniteNumber(sqlBulkApplyReadyApprovedCount) &&
      sqlBulkApplyReadyApprovedCount > 0
    ) {
      if (
        homeReadyToApply === null ||
        (homeReadyToApply === undefined && !skip.has("homeReadyToApply"))
      ) {
        pushMissing(
          "homeReadyToApply",
          sqlBulkApplyReadyApprovedCount,
          `SQLite reports ${sqlBulkApplyReadyApprovedCount} bulk-apply-ready approved job(s), but Home observed ${String(homeReadyToApply)}`,
        );
      }
      if (shortlistedApprovedBulkReadyCount === null) {
        pushMissing(
          "shortlistedApprovedBulkReadyCount",
          sqlBulkApplyReadyApprovedCount,
          `SQLite reports ${sqlBulkApplyReadyApprovedCount} bulk-apply-ready approved job(s), but Shortlisted › Approved observed null`,
        );
      }
    }
    if (
      isFiniteNumber(homeReadyToApply) &&
      isFiniteNumber(sqlBulkApplyReadyApprovedCount) &&
      homeReadyToApply !== sqlBulkApplyReadyApprovedCount
    ) {
      issues.push({
        kind: "home_ready_to_apply_vs_sqlite_mismatch",
        rule: "D3/T2",
        homeReadyToApply,
        sqlBulkApplyReadyApprovedCount,
      });
    }
    if (
      isFiniteNumber(shortlistedApprovedBulkReadyCount) &&
      isFiniteNumber(sqlBulkApplyReadyApprovedCount) &&
      shortlistedApprovedBulkReadyCount !== sqlBulkApplyReadyApprovedCount
    ) {
      issues.push({
        kind: "shortlisted_approved_bulk_vs_sqlite_mismatch",
        rule: "D3/T2",
        shortlistedApprovedBulkReadyCount,
        sqlBulkApplyReadyApprovedCount,
      });
    }
    if (
      isFiniteNumber(homeReadyToApply) &&
      isFiniteNumber(shortlistedApprovedBulkReadyCount) &&
      homeReadyToApply !== shortlistedApprovedBulkReadyCount
    ) {
      issues.push({
        kind: "home_ready_to_apply_vs_shortlisted_approved_mismatch",
        rule: "D3/T2",
        homeReadyToApply,
        shortlistedApprovedBulkReadyCount,
      });
    }
  }

  // 4) Applications Ready === Home waiting Ready (and SQLite actionable Ready if provided)
  if (
    applicationsReadyCount !== undefined ||
    sqlActionableReadyApplicationsCount !== undefined ||
    (homeWaitingReady !== undefined && !skip.has("applicationsReadyCount"))
  ) {
    if (
      applicationsReadyCount !== undefined ||
      sqlActionableReadyApplicationsCount !== undefined
    ) {
      checkedEquations.push("applications_ready_coherence");
    }
    const positiveExpectedReady = isFiniteNumber(
      sqlActionableReadyApplicationsCount,
    )
      ? sqlActionableReadyApplicationsCount
      : isFiniteNumber(homeWaitingReady)
        ? homeWaitingReady
        : 0;
    if (
      applicationsReadyCount === null &&
      positiveExpectedReady > 0 &&
      !skip.has("applicationsReadyCount")
    ) {
      pushMissing(
        "applicationsReadyCount",
        positiveExpectedReady,
        `Expected ${positiveExpectedReady} Ready application(s), but Applications observed null`,
      );
    }
    if (
      homeWaitingReady === null &&
      isFiniteNumber(applicationsReadyCount) &&
      applicationsReadyCount > 0 &&
      !skip.has("homeWaitingReady")
    ) {
      pushMissing(
        "homeWaitingReady",
        applicationsReadyCount,
        `Applications reports ${applicationsReadyCount} Ready application(s), but Home waiting Ready observed null`,
      );
    }
    if (
      isFiniteNumber(applicationsReadyCount) &&
      isFiniteNumber(homeWaitingReady) &&
      applicationsReadyCount !== homeWaitingReady
    ) {
      issues.push({
        kind: "applications_ready_vs_home_waiting_ready_mismatch",
        rule: "D3/T2",
        applicationsReadyCount,
        homeWaitingReady,
      });
    }
    if (isFiniteNumber(sqlActionableReadyApplicationsCount)) {
      if (
        isFiniteNumber(applicationsReadyCount) &&
        applicationsReadyCount !== sqlActionableReadyApplicationsCount
      ) {
        issues.push({
          kind: "applications_ready_vs_sqlite_mismatch",
          rule: "D3/T2",
          applicationsReadyCount,
          sqlActionableReadyApplicationsCount,
        });
      }
      if (
        isFiniteNumber(homeWaitingReady) &&
        homeWaitingReady !== sqlActionableReadyApplicationsCount
      ) {
        issues.push({
          kind: "home_waiting_ready_vs_sqlite_mismatch",
          rule: "D3/T2",
          homeWaitingReady,
          sqlActionableReadyApplicationsCount,
        });
      }
    }
  }

  // 5) Archived Needs you isolation: archivedLeakedNeedsYouCount === 0
  if (archivedLeakedNeedsYouCount !== undefined) {
    checkedEquations.push("archived_needs_you_isolation");
    if (archivedLeakedNeedsYouCount === null) {
      pushMissing(
        "archivedLeakedNeedsYouCount",
        0,
        "Archived Needs you leak observation returned null",
      );
    } else if (
      isFiniteNumber(archivedLeakedNeedsYouCount) &&
      archivedLeakedNeedsYouCount > 0
    ) {
      issues.push({
        kind: "archived_leaked_into_needs_you",
        rule: "D3/T2",
        archivedLeakedNeedsYouCount,
      });
    }
  }

  // 6) Settings external-browser truth: externalBrowserTruthIssues.length === 0
  if (
    externalBrowserTruthIssues !== undefined ||
    externalBrowser !== undefined
  ) {
    checkedEquations.push("external_browser_truth");
    const computed = externalBrowser
      ? evaluateExternalBrowserTruth(externalBrowser)
      : [];
    const provided = Array.isArray(externalBrowserTruthIssues)
      ? externalBrowserTruthIssues
      : [];
    const seenKinds = new Set();
    for (const issue of [...computed, ...provided]) {
      if (!issue?.kind || seenKinds.has(issue.kind)) continue;
      seenKinds.add(issue.kind);
      issues.push({
        ...issue,
        rule: issue.rule ?? "D3/T2",
      });
    }
  }

  // 7) Optional DOM `data-count` vs preload total parity checks
  if (Array.isArray(domParityChecks) && domParityChecks.length > 0) {
    checkedEquations.push("dom_data_count_parity");
    for (const check of domParityChecks) {
      if (!check || !check.metric) continue;
      const { metric, domCount, preloadCount, requireWhenPositive = true } = check;
      if (!isFiniteNumber(preloadCount)) continue;
      if (domCount === null || domCount === undefined) {
        if (requireWhenPositive && preloadCount > 0 && !skip.has(metric)) {
          pushMissing(
            metric,
            preloadCount,
            `Preload reports ${preloadCount} for ${metric}, but DOM data-count observed ${String(domCount)}`,
          );
        }
      } else if (isFiniteNumber(domCount) && domCount !== preloadCount) {
        issues.push({
          kind: `dom_count_vs_preload_mismatch:${metric}`,
          rule: "D3/T2",
          metric,
          domCount,
          preloadCount,
        });
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    checkedEquations,
    missingObservations,
  };
}

/**
 * Pure read-only SQLite snapshot for Gate W truth-equation sweeping.
 * Works identically on synthetic workspaces and cloned real-profile DBs.
 */
export function readSqlTruthSnapshot(sqlitePath) {
  if (!sqlitePath || !existsSync(sqlitePath)) {
    return {
      available: false,
      sqlActiveInFlight: null,
      sqlBulkApplyReadyApprovedCount: null,
      sqlBulkApplyReadyApprovedIds: [],
      sqlActionableReadyApplicationsCount: null,
      sqlUnfilledOrStaleReadyCount: null,
      sqlArchivedAnswerRunJobIds: [],
      sqlArchivedTrackerJobIds: [],
      sqlOpenNeedsYouTaskCount: null,
      sqlNeedsApprovalCount: null,
    };
  }

  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    db.function("_ai_access_wait", { deterministic: true }, (error) =>
      isAiProviderAccessMessage(error) ? 1 : 0,
    );

    const tableExists = (name) =>
      Boolean(
        db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
          )
          .get(name),
      );
    const columnExists = (table, column) => {
      if (!tableExists(table)) return false;
      const cols = db.prepare(`PRAGMA table_info(${table})`).all();
      return cols.some((c) => c?.name === column);
    };

    const hasApps = tableExists("applications");
    const hasResumes = tableExists("resumes");
    const hasTracker = tableExists("tracker");
    const hasProfileSettings = tableExists("profile_settings");
    const hasProfileGoals = tableExists("profile_goals");
    const hasNeedsYou = tableExists("needs_you");
    const hasAppNeedsYou = tableExists("application_needs_you");

    const hasPostingClosed = columnExists("applications", "posting_closed");
    const hasDisposition = columnExists("applications", "disposition");
    const hasSubmittedAt = columnExists("applications", "submitted_at");
    const hasOutcomeJson = columnExists(
      "applications",
      "submission_outcome_json",
    );
    const hasQuotaPaused = columnExists("applications", "site_quota_paused");
    const hasAttempt = columnExists("applications", "attempt");
    const hasAppError = columnExists("applications", "error");
    const hasJobHideOwner = columnExists("jobs", "hide_owner");
    const hasTrackerArchivedAt = columnExists("tracker", "archived_at");

    const appNotClosed = hasPostingClosed ? "a.posting_closed = 0" : "1=1";
    const appNotDisposed = hasDisposition ? "a.disposition IS NULL" : "1=1";
    const appActiveDisposition = hasDisposition
      ? "(a.disposition IS NULL OR a.disposition = 'blocked')"
      : "1=1";
    const appNotSubmitted = hasSubmittedAt ? "a.submitted_at IS NULL" : "1=1";
    const jobNotClosedListing = hasJobHideOwner
      ? "j.hide_owner IS NOT 'closed_listing'"
      : "1=1";

    // 1) Active in-flight applications, aligned verbatim with `home.ts` (`work` CTE)
    //    and `tracker.ts` (`HELD_UP_BY_NEEDS_YOU`): excludes queued/running access
    //    handoffs counted in `waitingOnYou`, queued rows awaiting Aggressive resume
    //    approval, archived rows, closed postings, submitted rows, and skipped rows.
    let sqlActiveInFlight = 0;
    if (hasApps) {
      const defaultAggExpr =
        hasProfileSettings && hasProfileGoals
          ? `(
              COALESCE((SELECT resume_application_mode FROM profile_settings WHERE id = 1), 'tailored_per_job') <> 'original_resume'
              AND COALESCE((SELECT tailoring_mode FROM profile_goals WHERE id = 1), 'balanced') = 'aggressive'
            )`
          : "0";
      const awaitsApprovalExpr = hasResumes
        ? `CASE WHEN a.state IN ('queued', 'needs_you') AND j.stage IN ('shortlisted', 'resume')
             THEN COALESCE((SELECT r.level = 'aggressive' AND (r.state <> 'ready' OR r.approved_at IS NULL)
               FROM resumes r WHERE r.job_id = a.job_id), ${defaultAggExpr})
             ELSE 0 END`
        : "0";

      let notHeldUpByNeedsYou = "1=1";
      if (hasAppNeedsYou && hasNeedsYou) {
        const hasLinkAttempt =
          hasAttempt && columnExists("application_needs_you", "attempt");
        const hasTaskKind = columnExists("needs_you", "kind");
        const heldTrackerJoin =
          hasTracker && hasTrackerArchivedAt
            ? "LEFT JOIN tracker tr ON tr.job_id = ha.job_id"
            : "";
        const heldNotArchived =
          hasTracker && hasTrackerArchivedAt ? "tr.archived_at IS NULL" : "1=1";
        const heldAttemptJoin = hasLinkAttempt
          ? "AND ha.attempt = hn.attempt"
          : "";
        const heldKindClause = hasTaskKind
          ? "OR (ht.kind <> 'question' AND ha.state IN ('queued', 'running'))"
          : "";
        const heldNotClosed = hasPostingClosed ? "ha.posting_closed = 0" : "1=1";
        const heldNotClosedListing = hasJobHideOwner
          ? "hj.hide_owner IS NOT 'closed_listing'"
          : "1=1";
        const heldActiveDisp = hasDisposition
          ? "(ha.disposition IS NULL OR ha.disposition = 'blocked')"
          : "1=1";
        const heldNotSubmitted = hasSubmittedAt
          ? "ha.submitted_at IS NULL"
          : "1=1";
        const heldUpByNeedsYouSql = `SELECT hn.application_id
          FROM application_needs_you hn
          JOIN needs_you ht ON ht.id = hn.task_id
          JOIN applications ha ON ha.id = hn.application_id ${heldAttemptJoin}
          JOIN jobs hj ON hj.id = ha.job_id
          ${heldTrackerJoin}
          WHERE ${heldNotArchived}
            AND ht.resolved_at IS NULL
            AND ht.parked_at IS NULL
            AND (ha.state IN ('needs_you', 'failed') ${heldKindClause})
            AND ${heldNotClosed}
            AND ${heldNotClosedListing}
            AND ${heldActiveDisp}
            AND ${heldNotSubmitted}`;
        notHeldUpByNeedsYou = `a.id NOT IN (${heldUpByNeedsYouSql})`;
      }

      const trackerJoin =
        hasTracker && hasTrackerArchivedAt
          ? "LEFT JOIN tracker t ON t.job_id = a.job_id"
          : "";
      const trackerNotArchived =
        hasTracker && hasTrackerArchivedAt ? "t.archived_at IS NULL" : "1=1";

      sqlActiveInFlight = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS n
             FROM applications a
             JOIN jobs j ON j.id = a.job_id
             ${trackerJoin}
             WHERE ${trackerNotArchived}
               AND ${appNotClosed}
               AND ${appActiveDisposition}
               AND ${appNotSubmitted}
               AND ${jobNotClosedListing}
               AND a.state IN ('queued', 'running', 'submitting')
               AND ${notHeldUpByNeedsYou}
               AND NOT (a.state = 'queued' AND (${awaitsApprovalExpr}))`,
          )
          .get()?.n ?? 0,
      );
    }

    // 2) Bulk-apply-ready approved jobs (`stage = 'resume'`), matching `home.ts`
    //    `readyToApply` + `shortlist-status.ts` (`REAPPROVED_AFTER_STOP` and
    //    `CAN_QUEUE_BULK_APPLICATION`) verbatim, including re-approved `failed`
    //    rows, archived exclusion, `posting_closed = 0`, `outcome_uncertain`
    //    exclusion, and `NOT APPLICATION_AWAITS_AI`.
    let sqlBulkApplyReadyApprovedIds = [];
    let sqlBulkApplyReadyUnblockedIds = [];
    if (hasResumes) {
      const notUncertain = hasOutcomeJson
        ? "COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'not_submitted') <> 'outcome_uncertain'"
        : "1=1";
      const quotaPausedRetry =
        hasQuotaPaused && hasAttempt
          ? "(a.site_quota_paused = 1 AND a.attempt = 0)"
          : "0";
      const applicationAwaitsAi = hasAppError
        ? `(a.state = 'failed' AND ${appNotDisposed} AND ${appNotClosed} AND ${appNotSubmitted}
            AND ${hasOutcomeJson ? "COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'not_submitted') = 'not_submitted'" : "1=1"}
            AND _ai_access_wait(a.error))`
        : "0";

      const failedReapprovable = hasDisposition || hasAppError
        ? `(a.state = 'failed' AND (${[
            hasDisposition ? "a.disposition IS NOT NULL" : null,
            hasAppError ? `a.error IS ${sqlQuote(APPLICATION_NOT_SENT_BY_PERSON)}` : null,
          ]
            .filter(Boolean)
            .join(" OR ")}))`
        : "0";

      const reapprovedAfterStop = `(
        (a.state = 'stopped' OR ${failedReapprovable})
        AND ${appNotSubmitted}
        AND ${appNotClosed}
        AND ${notUncertain}
        AND EXISTS (
          SELECT 1 FROM resumes r2
          WHERE r2.job_id = j.id
            AND r2.state = 'ready'
            AND (
              r2.approved_at > a.updated_at
              OR (
                j.stage_at > a.updated_at
                AND (
                  (j.stage = 'resume' AND r2.approved_at IS NOT NULL)
                  OR (j.stage = 'shortlisted' AND r2.level <> 'aggressive')
                )
              )
            )
        )
      )`;

      const allowedStopErrorsSql = [
        "",
        STOPPED_WITHOUT_RECORDED_REASON,
        APPLICATION_NOT_SENT_BY_PERSON,
        AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
        APPLY_ENDED_WITHOUT_REASON,
        ...APPLICATION_STOP_REASONS,
      ]
        .map(sqlQuote)
        .join(", ");

      const notArchivedTracker =
        hasTracker && hasTrackerArchivedAt
          ? "NOT EXISTS (SELECT 1 FROM tracker t WHERE t.job_id = j.id AND t.archived_at IS NOT NULL)"
          : "1=1";

      const canQueueBulk = hasApps
        ? `${notArchivedTracker} AND NOT EXISTS (
             SELECT 1 FROM applications a
             WHERE a.job_id = j.id
               AND NOT (
                 ${reapprovedAfterStop}
                 OR (
                   ${appNotSubmitted}
                   AND ${appNotDisposed}
                   AND ${appNotClosed}
                   AND ${notUncertain}
                   AND (
                     (a.state = 'failed' AND NOT ${applicationAwaitsAi})
                     OR (
                       a.state = 'stopped'
                       AND (
                         ${quotaPausedRetry}
                         OR ${hasAppError ? `COALESCE(trim(a.error), '') IN (${allowedStopErrorsSql})` : "1=1"}
                       )
                     )
                   )
                 )
               )
           )`
        : notArchivedTracker;

      const bulkReadyRows = db
        .prepare(
          `SELECT j.id, j.company
           FROM jobs j
           JOIN resumes r ON r.job_id = j.id
           WHERE j.stage = 'resume'
             AND r.state = 'ready'
             AND r.approved_at IS NOT NULL
             AND ${canQueueBulk}
           ORDER BY j.id`,
        )
        .all()
        .map((row) => ({
          id: Number(row.id),
          company: String(row.company ?? ""),
        }));
      sqlBulkApplyReadyApprovedIds = bulkReadyRows.map((row) => row.id);

      // Compute unblocked bulk-apply-ready approved jobs matching `home.ts`
      // `readyToApply` and `resume-commands.ts` `bulkApplyReadyWithoutEmployerBlockersCount`
      // (excluding jobs whose normalized employer has an open non-archived
      // sibling `needs_you` task).
      // Match `@nestor/contracts` `normalizeEmployerKey` verbatim (including
      // diacritic folding, C++/C# normalization, and trailing `EMPLOYER_SUFFIXES`).
      const EMPLOYER_SUFFIXES = new Set([
        "inc", "incorporated", "llc", "llp", "ltd", "limited", "gmbh", "ag",
        "ug", "kg", "se", "bv", "nv", "ab", "as", "asa", "aps", "oy", "oyj",
        "pty", "sa", "sas", "sarl", "sl", "spa", "srl", "plc", "corp",
        "corporation", "co", "company", "group", "holding", "holdings",
        "services", "labs", "technologies", "technology", "software",
        "solutions", "systems", "international", "global", "deutschland",
        "germany", "europe", "uk", "us", "usa",
      ]);
      const normalizeEmployerKeySql = (company) => {
        const folded = String(company ?? "")
          .normalize("NFKC")
          .replace(
            /(?<![\p{L}\p{N}])[a-z](?:\s*\.\s*[a-z])+\.?(?![\p{L}\p{N}])/giu,
            (abbr) => {
              const suffix = abbr.replace(/[.\s]/gu, "").toLowerCase();
              return EMPLOYER_SUFFIXES.has(suffix) ? suffix : abbr;
            },
          )
          .normalize("NFD")
          .replace(/\p{M}+/gu, "")
          .replace(/(^|[^a-z0-9])c\s*\+\s*\+(?=$|[^a-z0-9])/gi, "$1cplusplus")
          .replace(/(^|[^a-z0-9])c\s*#(?=$|[^a-z0-9])/gi, "$1csharp")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim();
        if (!folded) return null;
        const tokens = folded.split(" ");
        while (tokens.length > 1 && EMPLOYER_SUFFIXES.has(tokens[tokens.length - 1])) {
          tokens.pop();
        }
        const key = tokens.join(" ");
        if (
          [...tokens.join("")].length < 3 ||
          folded === "company not stated" ||
          folded === "company not stated on card" ||
          key === "company not stated" ||
          key === "company not stated on card"
        ) {
          return null;
        }
        return key;
      };
      const openEmployerJobsByKey = new Map();
      if (hasApps && hasNeedsYou && hasAppNeedsYou) {
        const trackerJoin =
          hasTracker && hasTrackerArchivedAt
            ? "LEFT JOIN tracker tr ON tr.job_id = a.job_id"
            : "";
        const trackerNotArchived =
          hasTracker && hasTrackerArchivedAt ? "AND tr.archived_at IS NULL" : "";
        const attemptJoin =
          hasAttempt && columnExists("application_needs_you", "attempt")
            ? "AND a.attempt = n.attempt"
            : "";
        const dispositionClause = hasDisposition
          ? "AND (a.disposition IS NULL OR a.disposition = 'blocked')"
          : "";
        const openEmpRows = db
          .prepare(
            `SELECT DISTINCT a.job_id AS jobId, j.company
             FROM needs_you t
             JOIN application_needs_you n ON n.task_id = t.id
             JOIN applications a ON a.id = n.application_id ${attemptJoin}
             JOIN jobs j ON j.id = a.job_id
             ${trackerJoin}
             WHERE t.resolved_at IS NULL
               AND t.parked_at IS NULL
               ${trackerNotArchived}
               AND ${appNotClosed}
               ${dispositionClause}
               AND ${appNotSubmitted}
               AND (
                 a.state IN ('needs_you', 'failed')
                 OR (t.kind <> 'question' AND a.state IN ('queued', 'running'))
               )`,
          )
          .all();
        for (const r of openEmpRows) {
          const key = normalizeEmployerKeySql(r.company);
          if (!key) continue;
          let jobSet = openEmployerJobsByKey.get(key);
          if (!jobSet) {
            jobSet = new Set();
            openEmployerJobsByKey.set(key, jobSet);
          }
          jobSet.add(Number(r.jobId));
        }
      }
      sqlBulkApplyReadyUnblockedIds = bulkReadyRows
        .filter((candidate) => {
          const key = normalizeEmployerKeySql(candidate.company);
          if (!key) return true;
          const waitingJobs = openEmployerJobsByKey.get(key);
          if (!waitingJobs || waitingJobs.size === 0) return true;
          for (const waitingJobId of waitingJobs) {
            if (waitingJobId !== candidate.id) return false;
          }
          return true;
        })
        .map((candidate) => candidate.id);
    }

    // 3) Actionable Ready applications (`ACTIONABLE_READY_APPLICATION` verbatim
    //    from `packages/db/src/job-store/application-send-review.ts`) vs total `state='ready'`
    let sqlActionableReadyApplicationsCount = 0;
    let sqlUnfilledOrStaleReadyCount = 0;
    if (hasApps) {
      const hasDetails = tableExists("application_details");
      const notArchived =
        hasTracker && hasTrackerArchivedAt
          ? "NOT EXISTS (SELECT 1 FROM tracker t WHERE t.job_id = a.job_id AND t.archived_at IS NOT NULL)"
          : "1=1";
      const declinedClause = (expr) =>
        `(lower(trim(coalesce(${expr}, ''))) LIKE 'did not apply%' OR lower(trim(coalesce(${expr}, ''))) LIKE 'the model finished without sending%')`;
      const outcomeNull = hasOutcomeJson
        ? "a.submission_outcome_json IS NULL"
        : "1=1";
      const unfilledDeclined = hasDetails
        ? `(
            a.state = 'ready'
            AND ${outcomeNull}
            AND (
              ${hasAppError ? declinedClause("a.error") : "0"}
              OR (
                NOT EXISTS (
                  SELECT 1 FROM application_details d
                  WHERE d.application_id = a.id
                    AND d.execution_json IS NOT NULL
                    AND d.review_json IS NOT NULL
                    AND (
                      json_array_length(d.review_json, '$.answers') > 0
                      OR json_array_length(d.review_json, '$.attachments') > 0
                      OR json_extract(d.review_json, '$.letter') IS NOT NULL
                      OR json_extract(d.review_json, '$.intermediateSaved')
                    )
                )
                AND (
                  ${hasAppError ? "trim(coalesce(a.error, '')) <> ''" : "0"}
                  OR EXISTS (
                    SELECT 1 FROM application_details d
                    WHERE d.application_id = a.id
                      AND d.review_json IS NOT NULL
                      AND d.execution_json IS NOT NULL
                      AND (
                        ${declinedClause("json_extract(d.execution_json, '$.detail')")}
                        OR ${declinedClause("json_extract(d.execution_json, '$.summary')")}
                      )
                  )
                )
              )
            )
          )`
        : "0";

      const totalReady = Number(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM applications WHERE state = 'ready'",
          )
          .get()?.n ?? 0,
      );
      sqlActionableReadyApplicationsCount = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS n
             FROM applications a
             WHERE a.state = 'ready'
               AND ${appNotClosed}
               AND ${appNotDisposed}
               AND ${notArchived}
               AND NOT ${unfilledDeclined}`,
          )
          .get()?.n ?? 0,
      );
      sqlUnfilledOrStaleReadyCount = Math.max(
        0,
        totalReady - sqlActionableReadyApplicationsCount,
      );
    }

    // 4) Archived tracker job IDs (for checking archived leaks into Needs you)
    let sqlArchivedTrackerJobIds = [];
    let sqlArchivedAnswerRunJobIds = [];
    if (hasTracker && hasTrackerArchivedAt) {
      sqlArchivedTrackerJobIds = db
        .prepare(
          "SELECT job_id AS id FROM tracker WHERE archived_at IS NOT NULL ORDER BY job_id",
        )
        .all()
        .map((r) => Number(r.id));
      if (hasApps && tableExists("application_answer_runs")) {
        const dismissedClause = columnExists("application_answer_runs", "dismissed")
          ? "ar.dismissed = 0"
          : "1=1";
        sqlArchivedAnswerRunJobIds = db
          .prepare(
            `SELECT DISTINCT a.job_id AS id
             FROM application_answer_runs ar
             JOIN applications a ON a.id = ar.application_id
             JOIN tracker t ON t.job_id = a.job_id
             WHERE t.archived_at IS NOT NULL
               AND ${dismissedClause}
             ORDER BY a.job_id`,
          )
          .all()
          .map((r) => Number(r.id));
      }
    }

    const sqlOpenNeedsYouTaskCount = tableExists("needs_you")
      ? Number(
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM needs_you WHERE resolved_at IS NULL AND parked_at IS NULL",
            )
            .get()?.n ?? 0,
        )
      : null;

    const sqlNeedsApprovalCount = hasResumes
      ? Number(
          db
            .prepare(
              `SELECT COUNT(*) AS n
               FROM jobs j
               JOIN resumes r ON r.job_id = j.id
               LEFT JOIN applications a ON a.job_id = j.id
               WHERE j.stage = 'shortlisted'
                 AND r.state = 'ready'
                 AND r.level = 'aggressive'
                 AND r.approved_at IS NULL
                 AND COALESCE(a.posting_closed, 0) = 0
                 AND (
                   a.id IS NULL
                   OR a.state IN ('queued', 'needs_you')
                   OR (
                     a.state = 'stopped'
                     AND (
                       COALESCE(trim(a.error), '') = 'Approve the current Aggressive resume draft before applying or sending.'
                       OR r.updated_at > a.updated_at
                       OR j.stage_at > a.updated_at
                     )
                   )
                 )`,
            )
            .get()?.n ?? 0,
        )
      : null;

    return {
      available: true,
      sqlActiveInFlight,
      sqlBulkApplyReadyApprovedCount: sqlBulkApplyReadyApprovedIds.length,
      sqlBulkApplyReadyApprovedIds,
      sqlBulkApplyReadyUnblockedCount: sqlBulkApplyReadyUnblockedIds.length,
      sqlBulkApplyReadyUnblockedIds,
      sqlActionableReadyApplicationsCount,
      sqlUnfilledOrStaleReadyCount,
      sqlArchivedAnswerRunJobIds,
      sqlArchivedTrackerJobIds,
      sqlOpenNeedsYouTaskCount,
      sqlNeedsApprovalCount,
    };
  } finally {
    db.close();
  }
}
