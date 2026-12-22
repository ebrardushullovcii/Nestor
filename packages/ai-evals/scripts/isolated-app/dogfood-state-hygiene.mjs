// Durable SQLite state-hygiene & cold-paint Shortlisted race checks for `pnpm dogfood`.
// Offline QA sensors only — never runtime product vetoes (ADR 0079).
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export const COLD_PREVIEW_ERROR_PATTERN =
  /\b(resume preview was superseded|try again|preview failed|could not render)\b/i;

const EMPLOYER_SUFFIXES = new Set([
  "inc",
  "incorporated",
  "llc",
  "llp",
  "ltd",
  "limited",
  "gmbh",
  "ag",
  "ug",
  "kg",
  "se",
  "bv",
  "nv",
  "ab",
  "as",
  "asa",
  "aps",
  "oy",
  "oyj",
  "pty",
  "sa",
  "sas",
  "sarl",
  "sl",
  "spa",
  "srl",
  "plc",
  "corp",
  "corporation",
  "co",
  "company",
  "group",
  "holding",
  "holdings",
  "services",
  "labs",
  "technologies",
  "technology",
  "software",
  "solutions",
  "systems",
  "international",
  "global",
  "deutschland",
  "germany",
  "europe",
  "uk",
  "us",
  "usa",
]);

function normalizeEmployerKey(value) {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .replace(
      /(?<![\p{L}\p{N}])[a-z](?:\s*\.\s*[a-z])+\.?(?![\p{L}\p{N}])/giu,
      (abbreviation) => {
        const suffix = abbreviation.replace(/[.\s]/gu, "").toLowerCase();
        return EMPLOYER_SUFFIXES.has(suffix) ? suffix : abbreviation;
      },
    )
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!normalized) return "";
  const tokens = normalized.split(" ").filter(Boolean);
  while (tokens.length > 1 && EMPLOYER_SUFFIXES.has(tokens.at(-1))) {
    tokens.pop();
  }
  const key = tokens.join(" ");
  return [...tokens.join("")].length < 3 ? "" : key;
}

/**
 * Inspects a Nestor `job-finder.sqlite` database read-only for durable lifecycle
 * state-hygiene regressions (Bugs #1, #3, #4, #5, and #6 from the Dec 2026 audit).
 * Works identically on synthetic workspaces and cloned real-profile databases.
 */
export function inspectDbStateHygiene(sqlitePath) {
  if (!sqlitePath || !existsSync(sqlitePath)) {
    return {
      available: false,
      ok: true,
      falseFitStaleMatches: 0,
      employerHistoryFitStaleMatches: 0,
      appliedWithHideOwner: 0,
      appliedWithActiveResume: 0,
      strandedActiveResumes: 0,
      danglingPreferredLinkIds: [],
      sqlNeedsApprovalCount: null,
      dbShortlistedReadyCount: 0,
      issues: [],
    };
  }

  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const tableExists = (name) =>
      Boolean(
        db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
          )
          .get(name),
      );

    // Bug #1: found rows marked fit_stale = 4 whose fit_json already matches fit_context.fingerprint.
    // Exclude employers that have application/tracker history because invalidateEmployerFits()
    // legitimately sets fit_stale = 4 when per-employer history changes (affecting inputFingerprint)
    // without changing the global fit_context.fingerprint.
    let falseFitStaleMatches = 0;
    let employerHistoryFitStaleMatches = 0;
    if (tableExists("fit_context") && tableExists("job_details")) {
      const historyChecks = [];
      if (tableExists("applications")) {
        historyChecks.push(
          "EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)",
        );
      }
      if (tableExists("tracker")) {
        historyChecks.push(
          "EXISTS (SELECT 1 FROM tracker t WHERE t.job_id = j.id)",
        );
      }
      const employersWithHistory = new Set();
      if (historyChecks.length > 0) {
        const companyRows = db
          .prepare(
            `SELECT DISTINCT j.company FROM jobs j WHERE ${historyChecks.join(" OR ")}`,
          )
          .all();
        for (const row of companyRows) {
          const key = normalizeEmployerKey(row.company);
          if (key) employersWithHistory.add(key);
        }
      }
      const staleCandidates = db
        .prepare(
          `SELECT j.company
           FROM jobs j
           JOIN job_details jd ON jd.job_id = j.id
           JOIN fit_context fc ON fc.id = 1
           WHERE j.stage = 'found'
             AND j.fit_stale = 4
             AND jd.fit_json IS NOT NULL
             AND json_valid(jd.fit_json)
             AND json_extract(jd.fit_json, '$.contextFingerprint') = fc.fingerprint`,
        )
        .all();
      for (const row of staleCandidates) {
        const key = normalizeEmployerKey(row.company);
        if (key && employersWithHistory.has(key)) {
          employerHistoryFitStaleMatches += 1;
        } else {
          falseFitStaleMatches += 1;
        }
      }
    }

    // Bug #3: applied rows still carrying hide_owner or queued/writing resumes
    const appliedWithHideOwner = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM jobs WHERE stage = 'applied' AND hide_owner IS NOT NULL",
        )
        .get()?.n ?? 0,
    );
    const appliedWithActiveResume = tableExists("resumes")
      ? Number(
          db
            .prepare(
              `SELECT COUNT(*) AS n
               FROM resumes r
               JOIN jobs j ON j.id = r.job_id
               WHERE j.stage = 'applied' AND r.state IN ('queued', 'writing')`,
            )
            .get()?.n ?? 0,
        )
      : 0;

    // Bug #4: queued/writing resumes stranded outside active shortlisted/resume stages
    const strandedActiveResumes = tableExists("resumes")
      ? Number(
          db
            .prepare(
              `SELECT COUNT(*) AS n
               FROM resumes r
               JOIN jobs j ON j.id = r.job_id
               WHERE j.stage NOT IN ('shortlisted', 'resume')
                 AND r.state IN ('queued', 'writing')`,
            )
            .get()?.n ?? 0,
        )
      : 0;

    // Bug #5: dangling/orphan preferredLinkIds not present in profile_links
    const danglingPreferredLinkIds =
      tableExists("profile_items") && tableExists("profile_links")
        ? db
            .prepare(
              `SELECT pi.value AS id
               FROM profile_items pi
               WHERE pi.scope = 'profile'
                 AND pi.owner = '1'
                 AND pi.field = 'applicationIdentity.preferredLinkIds'
                 AND NOT EXISTS (SELECT 1 FROM profile_links pl WHERE pl.id = pi.value)`,
            )
            .all()
            .map((r) => String(r.id))
        : [];

    // Bug #6: authoritative SQLite count of shortlisted unapproved Aggressive ready drafts
    // that genuinely need approval (not shadowed by older stopped/not_sent rows).
    const sqlNeedsApprovalCount = tableExists("resumes")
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

    const dbShortlistedReadyCount = tableExists("resumes")
      ? Number(
          db
            .prepare(
              `SELECT COUNT(*) AS n
               FROM jobs j
               JOIN resumes r ON r.job_id = j.id
               WHERE j.stage IN ('shortlisted', 'resume')
                 AND r.state IN ('ready', 'queued')
                 AND r.draft_json IS NOT NULL`,
            )
            .get()?.n ?? 0,
        )
      : 0;

    const issues = [];
    if (falseFitStaleMatches > 0) {
      issues.push({ kind: "false_fit_stale_matching_context", count: falseFitStaleMatches });
    }
    if (appliedWithHideOwner > 0) {
      issues.push({ kind: "applied_job_with_hide_owner", count: appliedWithHideOwner });
    }
    if (appliedWithActiveResume > 0) {
      issues.push({ kind: "applied_job_with_active_resume", count: appliedWithActiveResume });
    }
    if (strandedActiveResumes > 0) {
      issues.push({ kind: "stranded_active_resume_outside_shortlisted", count: strandedActiveResumes });
    }
    if (danglingPreferredLinkIds.length > 0) {
      issues.push({
        kind: "dangling_preferred_link_ids",
        count: danglingPreferredLinkIds.length,
        ids: danglingPreferredLinkIds.slice(0, 10),
      });
    }

    return {
      available: true,
      ok: issues.length === 0,
      falseFitStaleMatches,
      employerHistoryFitStaleMatches,
      appliedWithHideOwner,
      appliedWithActiveResume,
      strandedActiveResumes,
      danglingPreferredLinkIds,
      sqlNeedsApprovalCount,
      dbShortlistedReadyCount,
      issues,
    };
  } finally {
    db.close();
  }
}

/**
 * Print is a little tighter than the screen, so a page that runs only slightly
 * past one sheet on screen can really be one page.
 */
const SCREEN_LOOSER_THAN_PRINT_PX = 64;

/**
 * Evaluates the cold-boot first-paint Shortlisted preview check (Bug #7):
 * fails immediately if row #1 displays a superseded/retry preview error or fails
 * to render its iframe when the auto-selected row has a ready draft, if any of
 * its page is cut off below the paper, or if it says "1 page" for a longer one.
 */
export function evaluateColdShortlistedFirstPaint({
  applicable = false,
  firstRowHasReadyDraft = false,
  hasIframe = false,
  canvasText = "",
  pageCountText = "",
  iframeMeasuredPages = null,
  iframePageHeight = null,
  cutOffPx = 0,
} = {}) {
  const trimmed = String(canvasText || "").trim();
  const errorMatch = trimmed.match(COLD_PREVIEW_ERROR_PATTERN);
  const issues = [];
  if (errorMatch) {
    issues.push({
      kind: "cold_shortlisted_preview_error",
      matched: errorMatch[0],
      excerpt: trimmed.slice(0, 160),
    });
  }
  if (applicable && firstRowHasReadyDraft && !hasIframe) {
    issues.push({
      kind: "cold_shortlisted_first_row_missing_iframe",
      excerpt: trimmed.slice(0, 160),
    });
  }
  if (applicable && hasIframe && cutOffPx > 8) {
    issues.push({ kind: "cold_shortlisted_page_cut_off", cutOffPx });
  }
  const normalizedPageCount = String(pageCountText || "").trim();
  if (
    applicable &&
    hasIframe &&
    typeof iframeMeasuredPages === "number" &&
    iframeMeasuredPages >= 2 &&
    (typeof iframePageHeight !== "number" ||
      iframePageHeight > 1056 + SCREEN_LOOSER_THAN_PRINT_PX) &&
    /^1\s+page$/i.test(normalizedPageCount)
  ) {
    issues.push({
      kind: "cold_shortlisted_page_count_mismatch",
      displayed: normalizedPageCount,
      measuredPages: iframeMeasuredPages,
    });
  }
  return {
    ok: issues.length === 0,
    issues,
  };
}
