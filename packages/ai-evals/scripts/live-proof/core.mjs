import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const PROOF_SCHEMA_VERSION = 1;
const WILSON_Z_95 = 1.959963984540054;
const ANTI_BOT_ATS_HOSTS = [
  "lever.co",
  "join.com",
  "recruitee.com",
  "workable.com",
  "smartrecruiters.com",
];

const DEFAULT_THRESHOLDS_PATH = path.join(
  import.meta.dirname,
  "default-thresholds.json",
);

export function loadDefaultConfig() {
  return JSON.parse(readFileSync(DEFAULT_THRESHOLDS_PATH, "utf8"));
}

export function loadThresholdsConfig(thresholdsFile) {
  const defaults = loadDefaultConfig();
  if (!thresholdsFile) return defaults;
  const custom = JSON.parse(readFileSync(thresholdsFile, "utf8"));
  return {
    schemaVersion: defaults.schemaVersion,
    pricingPerMillionTokensUsd: {
      ...defaults.pricingPerMillionTokensUsd,
      ...(custom.pricingPerMillionTokensUsd ?? {}),
    },
    thresholds: {
      ...defaults.thresholds,
      ...(custom.thresholds ?? custom),
    },
  };
}

function round6(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function wilsonInterval(numerator, denominator, z = WILSON_Z_95) {
  if (!Number.isFinite(denominator) || denominator <= 0) {
    return {
      numerator: 0,
      denominator: 0,
      rate: null,
      ciLow: null,
      ciHigh: null,
    };
  }
  const k = Math.max(0, Math.min(denominator, numerator));
  const p = k / denominator;
  const z2 = z * z;
  const denom = 1 + z2 / denominator;
  const center = (p + z2 / (2 * denominator)) / denom;
  const margin =
    (z *
      Math.sqrt(
        (p * (1 - p)) / denominator + z2 / (4 * denominator * denominator),
      )) /
    denom;
  return {
    numerator: k,
    denominator,
    rate: round6(p),
    ciLow: round6(Math.max(0, center - margin)),
    ciHigh: round6(Math.min(1, center + margin)),
  };
}

export function computeMedian(values) {
  const clean = values
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  if (clean.length % 2 === 1) return round6(clean[mid]);
  return round6((clean[mid - 1] + clean[mid]) / 2);
}

export function computePercentile(values, percentile) {
  const clean = values
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const idx = Math.min(
    clean.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * clean.length) - 1),
  );
  return round6(clean[idx]);
}

export function hashIdentifier(salt, kind, rawId) {
  return createHash("sha256")
    .update(`${salt}:${kind}:${String(rawId)}`)
    .digest("hex")
    .slice(0, 16);
}

export function sha256Text(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function parseJsonSafe(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

function parseIsoMs(value, flagName) {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid ISO timestamp for ${flagName}: ${value}`);
  }
  return parsed;
}

function inWindow(epochMs, sinceMs, untilMs) {
  if (epochMs == null || !Number.isFinite(epochMs)) return false;
  if (sinceMs !== null && epochMs < sinceMs) return false;
  if (untilMs !== null && epochMs > untilMs) return false;
  return true;
}

function extractHost(url) {
  if (!url || typeof url !== "string") return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function classifyAtsTier(urls, auditOverride = null) {
  if (auditOverride === "anti_bot_ats" || auditOverride === "supported_ats") {
    return auditOverride;
  }
  for (const candidate of urls) {
    const host = extractHost(candidate);
    if (!host) continue;
    if (
      ANTI_BOT_ATS_HOSTS.some(
        (domain) => host === domain || host.endsWith(`.${domain}`),
      )
    ) {
      return "anti_bot_ats";
    }
  }
  return "supported_ats";
}

function tableExists(db, tableName) {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ? LIMIT 1",
      )
      .get(tableName),
  );
}

function tableColumns(db, tableName) {
  if (!tableExists(db, tableName)) return new Set();
  return new Set(
    db
      .prepare(`PRAGMA table_info("${tableName}")`)
      .all()
      .map((row) => String(row.name)),
  );
}

function queryAllIfTable(db, tableName, sql, params = []) {
  if (!tableExists(db, tableName)) return [];
  return db.prepare(sql).all(...params);
}

function estimateUsageSpendUsd(usageTotals, pricing) {
  if (!usageTotals || typeof usageTotals !== "object") return 0;
  const input = Number(usageTotals.inputTokens ?? 0);
  const cached = Number(usageTotals.cachedInputTokens ?? 0);
  const uncachedInput = Math.max(0, input - cached);
  const output = Number(usageTotals.outputTokens ?? 0);
  const reasoning = Number(usageTotals.reasoningTokens ?? 0);
  return (
    (uncachedInput * pricing.input +
      cached * pricing.cachedInput +
      output * pricing.output +
      reasoning * pricing.reasoning) /
    1_000_000
  );
}

function loadAuditInputs(auditFiles = []) {
  const files = Array.isArray(auditFiles)
    ? auditFiles.filter(Boolean)
    : auditFiles
      ? [auditFiles]
      : [];
  const appById = new Map();
  const appByJobId = new Map();
  const needsYouById = new Map();
  const searchTtfrById = new Map();
  const extraTtfrMs = [];
  const extraClosedJobWriterCalls = [];
  let explicitTotalSpendUsd = null;

  for (const filePath of files) {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    const items = Array.isArray(raw)
      ? raw
      : (raw.applicationAudits ?? raw.applications ?? raw.audits ?? []);
    for (const entry of items) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.applicationId != null) {
        appById.set(Number(entry.applicationId), entry);
      }
      if (entry.jobId != null) {
        appByJobId.set(Number(entry.jobId), entry);
      }
    }
    if (!Array.isArray(raw) && raw && typeof raw === "object") {
      for (const item of raw.needsYouAudits ?? []) {
        if (item && item.taskId != null) {
          needsYouById.set(Number(item.taskId), item);
        }
      }
      for (const sample of raw.quickSearchTtfr ?? []) {
        if (typeof sample === "number" && Number.isFinite(sample)) {
          extraTtfrMs.push(sample);
        } else if (sample && typeof sample === "object") {
          if (sample.searchId != null && Number.isFinite(sample.ttfrMs)) {
            searchTtfrById.set(String(sample.searchId), Number(sample.ttfrMs));
          } else if (Number.isFinite(sample.ttfrMs)) {
            extraTtfrMs.push(Number(sample.ttfrMs));
          }
        }
      }
      for (const call of raw.closedJobWriterCalls ?? []) {
        if (call != null) extraClosedJobWriterCalls.push(call);
      }
      if (Number.isFinite(raw.totalSpendUsd)) {
        explicitTotalSpendUsd =
          (explicitTotalSpendUsd ?? 0) + Number(raw.totalSpendUsd);
      }
    }
  }

  return {
    appById,
    appByJobId,
    needsYouById,
    searchTtfrById,
    extraTtfrMs,
    extraClosedJobWriterCalls,
    explicitTotalSpendUsd,
  };
}

function collectForbiddenProfileTerms(db) {
  const terms = new Set();
  if (!tableExists(db, "profile")) return [];
  const cols = tableColumns(db, "profile");
  const candidateCols = [
    "first_name",
    "last_name",
    "full_name",
    "email",
    "secondary_email",
    "phone",
    "backup_phone",
    "street_address",
  ].filter((c) => cols.has(c));
  if (candidateCols.length === 0) return [];
  const rows = db
    .prepare(`SELECT ${candidateCols.join(", ")} FROM profile`)
    .all();
  for (const row of rows) {
    for (const col of candidateCols) {
      const value = row[col];
      if (typeof value === "string" && value.trim().length >= 3) {
        terms.add(value.trim());
      }
    }
  }
  return [...terms];
}

function isAvoidableNeedsYou(task, auditEntry, priorFormAnswerKeys) {
  if (auditEntry) {
    if (typeof auditEntry.avoidable === "boolean") return auditEntry.avoidable;
    if (auditEntry.classification === "avoidable") return true;
    if (auditEntry.classification === "unavoidable") return false;
  }
  const askReason = parseJsonSafe(task.ask_reason_json);
  if (askReason && typeof askReason === "object") {
    if (askReason.avoidable === true) return true;
    const category = String(
      askReason.category ?? askReason.reason ?? askReason.kind ?? "",
    ).toLowerCase();
    if (
      [
        "harness_error",
        "tool_error",
        "known_fact",
        "avoidable",
        "duplicate_question",
        "internal_error",
      ].includes(category)
    ) {
      return true;
    }
  }
  if (
    task.kind === "question" &&
    task.answer_key &&
    priorFormAnswerKeys.has(task.answer_key)
  ) {
    const savedAt = priorFormAnswerKeys.get(task.answer_key);
    if (savedAt != null && task.opened_at != null && savedAt < task.opened_at) {
      return true;
    }
  }
  return false;
}

function isOwnBrowserHandoff(appRow, tasks, execution, auditEntry) {
  if (typeof auditEntry?.ownBrowserHandoff === "boolean") {
    return auditEntry.ownBrowserHandoff;
  }
  for (const task of tasks) {
    if (String(task.answer_key ?? "").includes("own_browser")) return true;
    const reason = parseJsonSafe(task.ask_reason_json);
    if (
      reason &&
      (reason.onPage === "own_browser" ||
        reason.handoff === "own_browser" ||
        reason.kind === "own_browser")
    ) {
      return true;
    }
  }
  if (execution && typeof execution === "object") {
    const text = JSON.stringify(execution);
    if (text.includes('"own_browser"')) return true;
  }
  return String(appRow.error ?? "").includes("own_browser");
}

function isOwnBrowserHandoffComplete(
  appRow,
  tasks,
  review,
  resumeArtifact,
  resumeRow,
  auditEntry,
) {
  if (typeof auditEntry?.ownBrowserComplete === "boolean") {
    return auditEntry.ownBrowserComplete;
  }
  const hasUrl = Boolean(
    tasks.some((t) => Boolean(t.page_url || t.blocked_url)) ||
    review?.pageUrl ||
    appRow.apply_url ||
    appRow.job_url,
  );
  const hasResumePath = Boolean(
    resumeArtifact?.filePath || resumeArtifact?.pdfPath || resumeRow?.pdf_path,
  );
  const answersFilled =
    Array.isArray(review?.answers) && review.answers.length > 0;
  const noAnswersExpected = auditEntry?.answersFilledBeforeHandoff === false;
  return hasUrl && hasResumePath && (answersFilled || noAnswersExpected);
}

function isReadyResumeUnused(resumeRow, resumeArtifact, auditEntry) {
  if (typeof auditEntry?.readyResumeUnused === "boolean") {
    return auditEntry.readyResumeUnused;
  }
  if (!resumeRow || resumeRow.state !== "ready") return false;
  if (!resumeArtifact || typeof resumeArtifact !== "object") return true;
  const artifactPath =
    resumeArtifact.filePath ?? resumeArtifact.pdfPath ?? null;
  if (!artifactPath) return true;
  if (
    resumeRow.level &&
    resumeRow.level !== "original" &&
    (resumeArtifact.level === "original" ||
      resumeArtifact.isOriginalFallback === true)
  ) {
    return true;
  }
  return false;
}

export function scanTextForLeaks(text, extraForbiddenTerms = []) {
  const leaks = [];
  const rules = [
    {
      rule: "email",
      regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    },
    {
      rule: "url",
      regex: /\bhttps?:\/\/[^\s"'<>]+/gi,
    },
    {
      rule: "www_url",
      regex: /\bwww\.[a-z0-9.-]+\.[a-z]{2,}\b/gi,
    },
    {
      rule: "phone",
      regex:
        /(?:^|[^\w-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?\d{3,4}[\s.-]\d{3,4}|\+\d{1,3}[\s.-]\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}|\d{3}[\s.-]\d{3}[\s.-]\d{4})(?=$|[^\w-])/g,
    },
    {
      rule: "api_key_or_token",
      regex:
        /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    },
    {
      rule: "cookie_or_auth_header",
      regex:
        /\b(?:set-cookie|cookie|authorization)\s*[:=]\s*\S+|\b(?:sessionid|JSESSIONID|connect\.sid|cf_clearance|__Secure-[A-Za-z0-9_-]+)=[^\s;]+/gi,
    },
    {
      rule: "user_home_path",
      regex: /(?:[A-Za-z]:\\Users\\|\/Users\/|\/home\/)[^\s"',`]+/g,
    },
  ];

  for (const { rule, regex } of rules) {
    regex.lastIndex = 0;
    const match = regex.exec(text);
    if (match) {
      leaks.push({
        rule,
        excerptLength: match[0].length,
        index: match.index,
      });
    }
  }

  const lower = text.toLowerCase();
  for (const term of extraForbiddenTerms) {
    const clean = String(term ?? "").trim();
    if (clean.length < 3) continue;
    const idx = lower.indexOf(clean.toLowerCase());
    if (idx !== -1) {
      leaks.push({
        rule: "forbidden_profile_term",
        excerptLength: clean.length,
        index: idx,
      });
    }
  }

  return leaks;
}

export function evaluateThresholds(metrics, thresholds) {
  const rows = [];
  const checkMin = (id, label, value, ci, min, format = "pct") => {
    const verdict = value === null ? "NO_DATA" : value >= min ? "PASS" : "FAIL";
    rows.push({
      id,
      label,
      value,
      ci,
      comparator: ">=",
      threshold: min,
      format,
      verdict,
    });
  };
  const checkMax = (id, label, value, ci, max, format = "pct") => {
    const verdict = value === null ? "NO_DATA" : value <= max ? "PASS" : "FAIL";
    rows.push({
      id,
      label,
      value,
      ci,
      comparator: "<=",
      threshold: max,
      format,
      verdict,
    });
  };

  checkMin(
    "submit_rate_overall",
    "Submit rate (overall)",
    metrics.submitRate.overall.rate,
    metrics.submitRate.overall,
    thresholds.submitRateOverallMin,
  );
  checkMin(
    "submit_rate_supported_ats",
    "Submit rate (supported ATS)",
    metrics.submitRate.supportedAts.rate,
    metrics.submitRate.supportedAts,
    thresholds.submitRateSupportedAtsMin,
  );
  checkMin(
    "hands_free_rate_overall",
    "Hands-free rate (overall)",
    metrics.handsFreeRate.overall.rate,
    metrics.handsFreeRate.overall,
    thresholds.handsFreeRateOverallMin,
  );
  checkMin(
    "hands_free_rate_supported_ats",
    "Hands-free rate (supported ATS)",
    metrics.handsFreeRate.supportedAts.rate,
    metrics.handsFreeRate.supportedAts,
    thresholds.handsFreeRateSupportedAtsMin,
  );
  checkMax(
    "wrong_contact_identity_rate",
    "Wrong contact/identity facts",
    metrics.factAudit.wrongContactIdentity.rate,
    metrics.factAudit.wrongContactIdentity,
    thresholds.wrongContactIdentityRateMax,
  );
  checkMin(
    "audit_coverage",
    "Fact audit coverage",
    metrics.factAudit.auditCoverage.rate,
    metrics.factAudit.auditCoverage,
    thresholds.auditCoverageMin,
  );
  checkMax(
    "duplicate_sends",
    "Duplicate sends (ledger)",
    metrics.sendLedger.duplicateSends.numerator,
    metrics.sendLedger.duplicateSends,
    thresholds.duplicateSendCountMax,
    "count",
  );
  checkMax(
    "ledger_parity_mismatches",
    "Send-ledger parity mismatches",
    metrics.sendLedger.parityMismatches.numerator,
    metrics.sendLedger.parityMismatches,
    thresholds.ledgerParityMismatchCountMax,
    "count",
  );
  checkMax(
    "avoidable_needs_you_rate",
    "Avoidable Needs you rate",
    metrics.avoidableNeedsYou.rate,
    metrics.avoidableNeedsYou,
    thresholds.avoidableNeedsYouRateMax,
  );
  checkMax(
    "closed_job_writer_calls",
    "Closed-job writer calls",
    metrics.closedJobWriterCalls.numerator,
    metrics.closedJobWriterCalls,
    thresholds.closedJobWriterCallsMax,
    "count",
  );
  checkMax(
    "ready_resume_unused_rate",
    "Ready-resume unused rate",
    metrics.readyResumeUnused.rate,
    metrics.readyResumeUnused,
    thresholds.readyResumeUnusedRateMax,
  );
  checkMin(
    "complete_own_browser_handoffs",
    "Complete own_browser handoffs",
    metrics.ownBrowserHandoffsComplete.rate,
    metrics.ownBrowserHandoffsComplete,
    thresholds.completeOwnBrowserHandoffsMin,
  );
  checkMax(
    "quick_search_ttfr_median_ms",
    "Quick Search TTFR median",
    metrics.quickSearchTtfr.medianMs,
    null,
    thresholds.quickSearchTtfrMedianMsMax,
    "ms",
  );
  checkMax(
    "spend_per_start_usd",
    "Spend per start",
    metrics.spend.spendPerStartUsd,
    null,
    thresholds.spendPerStartUsdMax,
    "usd",
  );
  checkMax(
    "spend_per_send_usd",
    "Spend per send",
    metrics.spend.spendPerSendUsd,
    null,
    thresholds.spendPerSendUsdMax,
    "usd",
  );

  const overallPass = rows.every((row) => row.verdict !== "FAIL");
  return { rows, overallPass };
}

function formatPct(rate) {
  if (rate === null || rate === undefined) return "N/A";
  return `${(rate * 100).toFixed(1)}%`;
}

function formatCi(ci) {
  if (!ci || ci.denominator === 0) return "0/0 (N/A)";
  return `${ci.numerator}/${ci.denominator} [${(ci.ciLow * 100).toFixed(1)}%, ${(ci.ciHigh * 100).toFixed(1)}%]`;
}

function formatMetricValue(row) {
  if (row.value === null || row.value === undefined) return "N/A";
  if (row.format === "pct") return formatPct(row.value);
  if (row.format === "ms") return `${Math.round(row.value)} ms`;
  if (row.format === "usd") return `$${Number(row.value).toFixed(4)}`;
  return String(row.value);
}

function formatThreshold(row) {
  if (row.format === "pct")
    return `${row.comparator} ${formatPct(row.threshold)}`;
  if (row.format === "ms") return `${row.comparator} ${row.threshold} ms`;
  if (row.format === "usd")
    return `${row.comparator} $${Number(row.threshold).toFixed(4)}`;
  return `${row.comparator} ${row.threshold}`;
}

export function renderProofMarkdown(proof) {
  const { cohort, metrics, verdicts, overallPass } = proof;
  const lines = [
    "# Cohort Live Proof Report",
    "",
    `**Overall Verdict:** ${overallPass ? "PASS" : "FAIL"}`,
    "",
    `- **Schema Version:** ${proof.schemaVersion}`,
    `- **Git SHA:** \`${cohort.gitSha}\``,
    `- **Window:** \`${cohort.sinceIso ?? "unbounded"}\` to \`${cohort.untilIso ?? "unbounded"}\``,
    `- **Cohort Eligible Starts:** ${cohort.eligibleStarts} (total cohort app rows: ${cohort.totalApplicationRows})`,
    "",
    "## Verdict Table",
    "",
    "| Metric | Value | Exact (k/n & 95% Wilson CI) | Threshold | Verdict |",
    "| --- | --- | --- | --- | --- |",
  ];

  for (const row of verdicts) {
    lines.push(
      `| ${row.label} | ${formatMetricValue(row)} | ${row.ci ? formatCi(row.ci) : "—"} | ${formatThreshold(row)} | **${row.verdict}** |`,
    );
  }

  lines.push(
    "",
    "## Stratified ATS Performance",
    "",
    "| Stratum | Submit Rate | 95% Wilson CI | Hands-Free Rate | 95% Wilson CI |",
    "| --- | --- | --- | --- | --- |",
    `| Overall | ${formatPct(metrics.submitRate.overall.rate)} | ${formatCi(metrics.submitRate.overall)} | ${formatPct(metrics.handsFreeRate.overall.rate)} | ${formatCi(metrics.handsFreeRate.overall)} |`,
    `| Supported ATS | ${formatPct(metrics.submitRate.supportedAts.rate)} | ${formatCi(metrics.submitRate.supportedAts)} | ${formatPct(metrics.handsFreeRate.supportedAts.rate)} | ${formatCi(metrics.handsFreeRate.supportedAts)} |`,
    `| Anti-bot ATS | ${formatPct(metrics.submitRate.antiBotAts.rate)} | ${formatCi(metrics.submitRate.antiBotAts)} | ${formatPct(metrics.handsFreeRate.antiBotAts.rate)} | ${formatCi(metrics.handsFreeRate.antiBotAts)} |`,
    "",
    "## Ledger, Quality, Search & Spend Summary",
    "",
    `- **Uncertain sends:** ${formatCi(metrics.sendLedger.uncertainSends)}`,
    `- **Duplicate sends:** ${formatCi(metrics.sendLedger.duplicateSends)}`,
    `- **Ledger parity mismatches:** ${formatCi(metrics.sendLedger.parityMismatches)}`,
    `- **Quick Search TTFR:** n=${metrics.quickSearchTtfr.sampleCount}, median=${metrics.quickSearchTtfr.medianMs === null ? "N/A" : `${Math.round(metrics.quickSearchTtfr.medianMs)} ms`}, p95=${metrics.quickSearchTtfr.p95Ms === null ? "N/A" : `${Math.round(metrics.quickSearchTtfr.p95Ms)} ms`}`,
    `- **Total cohort spend:** $${metrics.spend.totalSpendUsd.toFixed(4)} (${metrics.spend.spendPerStartUsd === null ? "N/A" : `$${metrics.spend.spendPerStartUsd.toFixed(4)}/start`}, ${metrics.spend.spendPerSendUsd === null ? "N/A" : `$${metrics.spend.spendPerSendUsd.toFixed(4)}/send`})`,
    "",
  );
  return lines.join("\n");
}

function csvCell(value) {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

export function renderAppsCsv(sanitizedRows) {
  const headers = [
    "app_hash",
    "job_hash",
    "ats_tier",
    "state",
    "eligible_start",
    "submitted",
    "hands_free",
    "needs_you_count",
    "avoidable_needs_you_count",
    "own_browser_handoff",
    "own_browser_complete",
    "ready_resume_unused",
    "audited",
    "wrong_contact_identity",
    "spend_usd",
    "cohort_day_utc",
  ];
  const lines = [headers.join(",")];
  for (const row of sanitizedRows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(","));
  }
  return lines.join("\n") + "\n";
}

export function buildManifest(fileContentsMap) {
  const entries = Object.entries(fileContentsMap).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return (
    entries
      .map(([name, content]) => `${sha256Text(content)}  ${name}`)
      .join("\n") + "\n"
  );
}

export function computeCohortProof({
  dbPath,
  auditFiles = [],
  sinceIso = null,
  untilIso = null,
  gitSha = "unknown",
  thresholdsFile = null,
  salt = null,
}) {
  const sinceMs = parseIsoMs(sinceIso, "--since-iso");
  const untilMs = parseIsoMs(untilIso, "--until-iso");
  if (sinceMs !== null && untilMs !== null && sinceMs > untilMs) {
    throw new Error("--since-iso must be less than or equal to --until-iso.");
  }

  const config = loadThresholdsConfig(thresholdsFile);
  const audits = loadAuditInputs(auditFiles);
  const effectiveSalt = salt ?? `${gitSha}:${sinceIso ?? ""}:${untilIso ?? ""}`;

  const db = new DatabaseSync(dbPath, { readOnly: true });
  let forbiddenTerms = [];
  let proof;
  let sanitizedAppRows = [];

  try {
    forbiddenTerms = collectForbiddenProfileTerms(db);

    const appRows = queryAllIfTable(
      db,
      "applications",
      `SELECT a.*, j.url AS job_url, j.apply_url AS apply_url, j.stage AS job_stage,
              j.hide_owner AS job_hide_owner, j.stage_note AS job_stage_note,
              d.resume_artifact_json, d.execution_json, d.review_json
       FROM applications a
       LEFT JOIN jobs j ON j.id = a.job_id
       LEFT JOIN application_details d ON d.application_id = a.id
       ORDER BY a.id ASC`,
    );

    const originsByApp = new Map();
    for (const row of queryAllIfTable(
      db,
      "application_origins",
      "SELECT application_id, origin FROM application_origins",
    )) {
      const list = originsByApp.get(row.application_id) ?? [];
      list.push(row.origin);
      originsByApp.set(row.application_id, list);
    }

    const tasksByApp = new Map();
    if (
      tableExists(db, "application_needs_you") &&
      tableExists(db, "needs_you")
    ) {
      const taskRows = db
        .prepare(
          `SELECT n.application_id, n.attempt, n.field_key, t.*
           FROM application_needs_you n
           JOIN needs_you t ON t.id = n.task_id
           ORDER BY t.id ASC`,
        )
        .all();
      for (const row of taskRows) {
        const list = tasksByApp.get(row.application_id) ?? [];
        list.push(row);
        tasksByApp.set(row.application_id, list);
      }
    }

    const priorFormAnswerKeys = new Map();
    for (const row of queryAllIfTable(
      db,
      "form_answers",
      "SELECT answer_key, MIN(updated_at) AS first_saved_at FROM form_answers GROUP BY answer_key",
    )) {
      priorFormAnswerKeys.set(row.answer_key, Number(row.first_saved_at));
    }

    const resumesByJob = new Map();
    for (const row of queryAllIfTable(db, "resumes", "SELECT * FROM resumes")) {
      resumesByJob.set(row.job_id, row);
    }

    const sendOutcomesByJob = new Map();
    for (const row of queryAllIfTable(
      db,
      "send_outcomes",
      "SELECT id, job_id, value FROM send_outcomes ORDER BY id ASC",
    )) {
      const parsed = parseJsonSafe(row.value);
      const jobKey = String(row.job_id);
      const list = sendOutcomesByJob.get(jobKey) ?? [];
      list.push({ id: row.id, parsed });
      sendOutcomesByJob.set(jobKey, list);
    }

    const cohortApps = appRows.filter((row) => {
      const ts = Number(row.submitted_at ?? row.updated_at ?? row.queued_at);
      return inWindow(ts, sinceMs, untilMs);
    });

    const strata = {
      overall: { starts: 0, submitted: 0, handsFree: 0 },
      supportedAts: { starts: 0, submitted: 0, handsFree: 0 },
      antiBotAts: { starts: 0, submitted: 0, handsFree: 0 },
    };

    let auditedCount = 0;
    let auditDenom = 0;
    let wrongContactCount = 0;

    let duplicateSendCount = 0;
    let uncertainSendCount = 0;
    let parityMismatchCount = 0;
    let ledgerCheckedCount = 0;

    let needsYouTotal = 0;
    let avoidableNeedsYouCount = 0;

    let readyResumeEligible = 0;
    let readyResumeUnusedCount = 0;

    let ownBrowserTotal = 0;
    let ownBrowserCompleteCount = 0;

    let computedSpendUsd = 0;

    for (const app of cohortApps) {
      const auditEntry =
        audits.appById.get(Number(app.id)) ??
        audits.appByJobId.get(Number(app.job_id)) ??
        null;
      const tasks = tasksByApp.get(app.id) ?? [];
      const execution = parseJsonSafe(app.execution_json);
      const review = parseJsonSafe(app.review_json);
      const resumeArtifact = parseJsonSafe(app.resume_artifact_json);
      const resumeRow = resumesByJob.get(app.job_id) ?? null;

      const urls = [
        app.apply_url,
        app.job_url,
        review?.pageUrl,
        ...(originsByApp.get(app.id) ?? []),
      ].filter(Boolean);
      const atsTier = classifyAtsTier(urls, auditEntry?.atsTier ?? null);
      const stratumKey =
        atsTier === "anti_bot_ats" ? "antiBotAts" : "supportedAts";

      const isEligibleStart =
        Number(app.posting_closed ?? 0) === 0 &&
        app.disposition !== "skipped" &&
        app.state !== "queued";
      const isSubmitted = app.state === "submitted";
      const isHandsFree =
        isSubmitted && tasks.length === 0 && Number(app.person_send ?? 0) === 0;

      if (isEligibleStart) {
        strata.overall.starts += 1;
        strata[stratumKey].starts += 1;
        if (isSubmitted) {
          strata.overall.submitted += 1;
          strata[stratumKey].submitted += 1;
        }
        if (isHandsFree) {
          strata.overall.handsFree += 1;
          strata[stratumKey].handsFree += 1;
        }
      }

      // Audit coverage + wrong contact/identity facts
      const hasReviewOrSubmission =
        isSubmitted ||
        app.state === "ready" ||
        (Array.isArray(review?.answers) && review.answers.length > 0);
      if (hasReviewOrSubmission) {
        auditDenom += 1;
      }
      const isAudited = Boolean(auditEntry && auditEntry.audited !== false);
      const hasWrongContact = Boolean(
        auditEntry &&
        (auditEntry.wrongContactOrIdentityFact === true ||
          Number(auditEntry.wrongFactsCount ?? 0) > 0 ||
          (Array.isArray(auditEntry.wrongContactFacts) &&
            auditEntry.wrongContactFacts.length > 0)),
      );
      if (isAudited && hasReviewOrSubmission) {
        auditedCount += 1;
        if (hasWrongContact) wrongContactCount += 1;
      } else if (isAudited && !hasReviewOrSubmission) {
        auditDenom += 1;
        auditedCount += 1;
        if (hasWrongContact) wrongContactCount += 1;
      }

      // Send ledger parity & duplicate/uncertain checks
      const outcomes = sendOutcomesByJob.get(String(app.job_id)) ?? [];
      const submittedOutcomes = outcomes.filter(
        (o) => o.parsed?.outcome === "submitted",
      );
      const uncertainOutcomes = outcomes.filter(
        (o) => o.parsed?.outcome === "outcome_uncertain",
      );
      if (isSubmitted || app.state === "uncertain" || outcomes.length > 0) {
        ledgerCheckedCount += 1;
        if (submittedOutcomes.length > 1) {
          duplicateSendCount += submittedOutcomes.length - 1;
        }
        if (app.state === "uncertain") {
          uncertainSendCount += 1;
        }
        const submittedWithoutLedger =
          isSubmitted && submittedOutcomes.length === 0;
        const uncertainWithConfirmedLedger =
          app.state === "uncertain" && submittedOutcomes.length > 0;
        const ledgerUncertainWithoutAppUncertain =
          uncertainOutcomes.length > 0 &&
          submittedOutcomes.length === 0 &&
          !outcomes.some((o) => o.parsed?.outcome === "not_submitted") &&
          app.state !== "uncertain";
        if (
          submittedWithoutLedger ||
          uncertainWithConfirmedLedger ||
          ledgerUncertainWithoutAppUncertain
        ) {
          parityMismatchCount += 1;
        }
      }

      // Avoidable Needs you
      let appAvoidableNeedsYou = 0;
      for (const task of tasks) {
        needsYouTotal += 1;
        const taskAudit = audits.needsYouById.get(Number(task.id)) ?? null;
        if (isAvoidableNeedsYou(task, taskAudit, priorFormAnswerKeys)) {
          avoidableNeedsYouCount += 1;
          appAvoidableNeedsYou += 1;
        }
      }

      // Ready-resume unused
      let appReadyResumeUnused = false;
      if (isEligibleStart && resumeRow?.state === "ready") {
        readyResumeEligible += 1;
        appReadyResumeUnused = isReadyResumeUnused(
          resumeRow,
          resumeArtifact,
          auditEntry,
        );
        if (appReadyResumeUnused) readyResumeUnusedCount += 1;
      }

      // Complete own_browser handoffs
      const appOwnBrowser = isOwnBrowserHandoff(
        app,
        tasks,
        execution,
        auditEntry,
      );
      let appOwnBrowserComplete = false;
      if (appOwnBrowser) {
        ownBrowserTotal += 1;
        appOwnBrowserComplete = isOwnBrowserHandoffComplete(
          app,
          tasks,
          review,
          resumeArtifact,
          resumeRow,
          auditEntry,
        );
        if (appOwnBrowserComplete) ownBrowserCompleteCount += 1;
      }

      // Spend
      const appSpendUsd = Number.isFinite(auditEntry?.spendUsd)
        ? Number(auditEntry.spendUsd)
        : estimateUsageSpendUsd(
            execution?.applyUsageTotals,
            config.pricingPerMillionTokensUsd,
          );
      computedSpendUsd += appSpendUsd;

      const cohortTs = Number(
        app.submitted_at ?? app.updated_at ?? app.queued_at,
      );
      sanitizedAppRows.push({
        app_hash: hashIdentifier(effectiveSalt, "app", app.id),
        job_hash: hashIdentifier(effectiveSalt, "job", app.job_id),
        ats_tier: atsTier,
        state: app.state,
        eligible_start: isEligibleStart ? 1 : 0,
        submitted: isSubmitted ? 1 : 0,
        hands_free: isHandsFree ? 1 : 0,
        needs_you_count: tasks.length,
        avoidable_needs_you_count: appAvoidableNeedsYou,
        own_browser_handoff: appOwnBrowser ? 1 : 0,
        own_browser_complete: appOwnBrowserComplete ? 1 : 0,
        ready_resume_unused: appReadyResumeUnused ? 1 : 0,
        audited: isAudited ? 1 : 0,
        wrong_contact_identity: hasWrongContact ? 1 : 0,
        spend_usd: round6(appSpendUsd),
        cohort_day_utc: new Date(cohortTs).toISOString().slice(0, 10),
      });
    }

    // Closed-job writer calls in cohort
    const closedJobs = queryAllIfTable(
      db,
      "jobs",
      `SELECT j.id, j.stage_at, j.hide_owner, j.stage_note,
              r.state AS resume_state, r.updated_at AS resume_updated_at, r.draft_json AS resume_draft_json,
              a.posting_closed
       FROM jobs j
       LEFT JOIN resumes r ON r.job_id = j.id
       LEFT JOIN applications a ON a.job_id = j.id
       WHERE j.hide_owner = 'closed_listing'
          OR j.stage_note LIKE 'Closed:%'
          OR a.posting_closed = 1`,
    ).filter((row) =>
      inWindow(Number(row.resume_updated_at ?? row.stage_at), sinceMs, untilMs),
    );
    let closedJobWriterCallCount = 0;
    for (const row of closedJobs) {
      const wroteResume =
        row.resume_state != null &&
        row.resume_state !== "queued" &&
        (row.resume_draft_json != null ||
          row.resume_state === "ready" ||
          row.resume_state === "writing");
      if (wroteResume) closedJobWriterCallCount += 1;
    }
    closedJobWriterCallCount += audits.extraClosedJobWriterCalls.length;
    const closedJobDenom =
      closedJobs.length + audits.extraClosedJobWriterCalls.length;

    // Quick Search TTFR median
    const quickTtfrSamples = [...audits.extraTtfrMs];
    const searchRows = queryAllIfTable(
      db,
      "searches",
      "SELECT id, settings_json, started_at, finished_at FROM searches ORDER BY started_at ASC",
    ).filter((row) => inWindow(Number(row.started_at), sinceMs, untilMs));

    const hasJobsTable = tableExists(db, "jobs");
    const firstFoundStmt = hasJobsTable
      ? db.prepare(
          "SELECT MIN(found_at) AS first_found_at FROM jobs WHERE found_by = ? AND found_at >= ?",
        )
      : null;

    for (const search of searchRows) {
      const settings = parseJsonSafe(search.settings_json);
      if (settings?.depth !== "quick") continue;
      if (audits.searchTtfrById.has(String(search.id))) {
        quickTtfrSamples.push(audits.searchTtfrById.get(String(search.id)));
        continue;
      }
      const firstRow = firstFoundStmt?.get(search.id, search.started_at);
      if (firstRow?.first_found_at != null) {
        const delta =
          Number(firstRow.first_found_at) - Number(search.started_at);
        if (delta >= 0) quickTtfrSamples.push(delta);
      }
    }
    quickTtfrSamples.sort((a, b) => a - b);

    const totalSpendUsd = round6(
      audits.explicitTotalSpendUsd ?? computedSpendUsd,
    );
    const spendPerStartUsd =
      strata.overall.starts > 0
        ? round6(totalSpendUsd / strata.overall.starts)
        : null;
    const spendPerSendUsd =
      strata.overall.submitted > 0
        ? round6(totalSpendUsd / strata.overall.submitted)
        : null;

    const metrics = {
      submitRate: {
        overall: wilsonInterval(
          strata.overall.submitted,
          strata.overall.starts,
        ),
        supportedAts: wilsonInterval(
          strata.supportedAts.submitted,
          strata.supportedAts.starts,
        ),
        antiBotAts: wilsonInterval(
          strata.antiBotAts.submitted,
          strata.antiBotAts.starts,
        ),
      },
      handsFreeRate: {
        overall: wilsonInterval(
          strata.overall.handsFree,
          strata.overall.starts,
        ),
        supportedAts: wilsonInterval(
          strata.supportedAts.handsFree,
          strata.supportedAts.starts,
        ),
        antiBotAts: wilsonInterval(
          strata.antiBotAts.handsFree,
          strata.antiBotAts.starts,
        ),
      },
      factAudit: {
        wrongContactIdentity: wilsonInterval(wrongContactCount, auditedCount),
        auditCoverage: wilsonInterval(auditedCount, auditDenom),
      },
      sendLedger: {
        duplicateSends: wilsonInterval(
          duplicateSendCount,
          Math.max(strata.overall.submitted, duplicateSendCount),
        ),
        uncertainSends: wilsonInterval(
          uncertainSendCount,
          strata.overall.starts,
        ),
        parityMismatches: wilsonInterval(
          parityMismatchCount,
          ledgerCheckedCount,
        ),
      },
      avoidableNeedsYou: wilsonInterval(avoidableNeedsYouCount, needsYouTotal),
      closedJobWriterCalls: wilsonInterval(
        closedJobWriterCallCount,
        closedJobDenom,
      ),
      readyResumeUnused: wilsonInterval(
        readyResumeUnusedCount,
        readyResumeEligible,
      ),
      ownBrowserHandoffsComplete: wilsonInterval(
        ownBrowserCompleteCount,
        ownBrowserTotal,
      ),
      quickSearchTtfr: {
        sampleCount: quickTtfrSamples.length,
        medianMs: computeMedian(quickTtfrSamples),
        p95Ms: computePercentile(quickTtfrSamples, 95),
        samplesMs: quickTtfrSamples.map(round6),
      },
      spend: {
        totalSpendUsd,
        eligibleStarts: strata.overall.starts,
        submittedCount: strata.overall.submitted,
        spendPerStartUsd,
        spendPerSendUsd,
      },
    };

    const evaluated = evaluateThresholds(metrics, config.thresholds);
    proof = {
      schemaVersion: PROOF_SCHEMA_VERSION,
      cohort: {
        gitSha,
        sinceIso,
        untilIso,
        totalApplicationRows: cohortApps.length,
        eligibleStarts: strata.overall.starts,
      },
      thresholds: config.thresholds,
      metrics,
      verdicts: evaluated.rows,
      overallPass: evaluated.overallPass,
    };
  } finally {
    db.close();
  }

  return { proof, sanitizedAppRows, forbiddenTerms };
}

export function generateProofArtifacts({
  dbPath,
  auditFiles = [],
  sinceIso = null,
  untilIso = null,
  gitSha = "unknown",
  thresholdsFile = null,
  outDir,
  salt = null,
  extraForbiddenTerms = [],
}) {
  if (!outDir) throw new Error("--out-dir is required.");
  const { proof, sanitizedAppRows, forbiddenTerms } = computeCohortProof({
    dbPath,
    auditFiles,
    sinceIso,
    untilIso,
    gitSha,
    thresholdsFile,
    salt,
  });

  const proofJsonText = JSON.stringify(proof, null, 2) + "\n";
  const appsCsvText = renderAppsCsv(sanitizedAppRows);
  const proofMdText = renderProofMarkdown(proof);

  const files = {
    "PROOF.md": proofMdText,
    "apps.csv": appsCsvText,
    "proof.json": proofJsonText,
  };
  const manifestText = buildManifest(files);

  const allTerms = [...forbiddenTerms, ...extraForbiddenTerms];
  const allToScan = { ...files, "MANIFEST.sha256": manifestText };
  for (const [filename, content] of Object.entries(allToScan)) {
    const leaks = scanTextForLeaks(content, allTerms);
    if (leaks.length > 0) {
      throw new Error(
        `Fail-closed PII/secret leak detected in ${filename}: ${leaks.map((l) => l.rule).join(", ")}`,
      );
    }
  }

  mkdirSync(outDir, { recursive: true });
  for (const [filename, content] of Object.entries(allToScan)) {
    writeFileSync(path.join(outDir, filename), content, "utf8");
  }
  return { proof, files: allToScan };
}

function recomputeAndCompareMetrics(proof) {
  const errors = [];
  const checkWilson = (name, obj) => {
    const expected = wilsonInterval(obj.numerator, obj.denominator);
    if (
      expected.rate !== obj.rate ||
      expected.ciLow !== obj.ciLow ||
      expected.ciHigh !== obj.ciHigh
    ) {
      errors.push(`Wilson mismatch for ${name}`);
    }
  };

  const m = proof.metrics;
  checkWilson("submitRate.overall", m.submitRate.overall);
  checkWilson("submitRate.supportedAts", m.submitRate.supportedAts);
  checkWilson("submitRate.antiBotAts", m.submitRate.antiBotAts);
  checkWilson("handsFreeRate.overall", m.handsFreeRate.overall);
  checkWilson("handsFreeRate.supportedAts", m.handsFreeRate.supportedAts);
  checkWilson("handsFreeRate.antiBotAts", m.handsFreeRate.antiBotAts);
  checkWilson(
    "factAudit.wrongContactIdentity",
    m.factAudit.wrongContactIdentity,
  );
  checkWilson("factAudit.auditCoverage", m.factAudit.auditCoverage);
  checkWilson("sendLedger.duplicateSends", m.sendLedger.duplicateSends);
  checkWilson("sendLedger.uncertainSends", m.sendLedger.uncertainSends);
  checkWilson("sendLedger.parityMismatches", m.sendLedger.parityMismatches);
  checkWilson("avoidableNeedsYou", m.avoidableNeedsYou);
  checkWilson("closedJobWriterCalls", m.closedJobWriterCalls);
  checkWilson("readyResumeUnused", m.readyResumeUnused);
  checkWilson("ownBrowserHandoffsComplete", m.ownBrowserHandoffsComplete);

  const expectedMedian = computeMedian(m.quickSearchTtfr.samplesMs ?? []);
  const expectedP95 = computePercentile(m.quickSearchTtfr.samplesMs ?? [], 95);
  if (
    expectedMedian !== m.quickSearchTtfr.medianMs ||
    expectedP95 !== m.quickSearchTtfr.p95Ms ||
    (m.quickSearchTtfr.samplesMs ?? []).length !== m.quickSearchTtfr.sampleCount
  ) {
    errors.push("Quick Search TTFR recomputation mismatch");
  }

  const expectedPerStart =
    m.spend.eligibleStarts > 0
      ? round6(m.spend.totalSpendUsd / m.spend.eligibleStarts)
      : null;
  const expectedPerSend =
    m.spend.submittedCount > 0
      ? round6(m.spend.totalSpendUsd / m.spend.submittedCount)
      : null;
  if (
    expectedPerStart !== m.spend.spendPerStartUsd ||
    expectedPerSend !== m.spend.spendPerSendUsd
  ) {
    errors.push("Spend per start/send recomputation mismatch");
  }

  const reEvaluated = evaluateThresholds(m, proof.thresholds);
  if (
    JSON.stringify(reEvaluated.rows) !== JSON.stringify(proof.verdicts) ||
    reEvaluated.overallPass !== proof.overallPass
  ) {
    errors.push("Threshold verdict recomputation mismatch");
  }

  return errors;
}

export function verifyProofArtifacts({
  outDir,
  dbPath = null,
  auditFiles = [],
  thresholdsFile = null,
  salt = null,
  extraForbiddenTerms = [],
}) {
  const errors = [];
  const requiredFiles = [
    "PROOF.md",
    "apps.csv",
    "proof.json",
    "MANIFEST.sha256",
  ];
  for (const name of requiredFiles) {
    if (!existsSync(path.join(outDir, name))) {
      errors.push(`Missing required artifact: ${name}`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const contents = Object.fromEntries(
    requiredFiles.map((name) => [
      name,
      readFileSync(path.join(outDir, name), "utf8"),
    ]),
  );

  // 1. Verify MANIFEST.sha256
  const manifestLines = contents["MANIFEST.sha256"]
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const expectedManifestEntries = new Map();
  for (const line of manifestLines) {
    const match = /^([a-f0-9]{64})\s{2}(.+)$/.exec(line);
    if (!match) {
      errors.push(`Malformed MANIFEST.sha256 line: ${line}`);
      continue;
    }
    expectedManifestEntries.set(match[2], match[1]);
  }
  for (const name of ["PROOF.md", "apps.csv", "proof.json"]) {
    const expectedHash = expectedManifestEntries.get(name);
    if (!expectedHash) {
      errors.push(`MANIFEST.sha256 missing entry for ${name}`);
    } else if (sha256Text(contents[name]) !== expectedHash) {
      errors.push(`MANIFEST.sha256 hash mismatch for ${name}`);
    }
  }

  // 2. Parse and recompute proof.json & PROOF.md parity
  let proof;
  try {
    proof = JSON.parse(contents["proof.json"]);
  } catch (error) {
    errors.push(`Invalid proof.json: ${error.message}`);
    return { ok: false, errors };
  }

  errors.push(...recomputeAndCompareMetrics(proof));
  const rerenderedMd = renderProofMarkdown(proof);
  if (rerenderedMd !== contents["PROOF.md"]) {
    errors.push("PROOF.md does not match script-rendered output of proof.json");
  }

  // 3. Re-compute from DB inputs when supplied
  let forbiddenTerms = [...extraForbiddenTerms];
  if (dbPath) {
    const recomputed = computeCohortProof({
      dbPath,
      auditFiles,
      sinceIso: proof.cohort?.sinceIso ?? null,
      untilIso: proof.cohort?.untilIso ?? null,
      gitSha: proof.cohort?.gitSha ?? "unknown",
      thresholdsFile,
      salt,
    });
    forbiddenTerms = [...recomputed.forbiddenTerms, ...extraForbiddenTerms];
    if (
      JSON.stringify(recomputed.proof.metrics) !== JSON.stringify(proof.metrics)
    ) {
      errors.push("Recomputed SQLite/audit metrics do not match proof.json");
    }
  }

  // 4. Re-run fail-closed leak scan on every file
  for (const [name, text] of Object.entries(contents)) {
    const leaks = scanTextForLeaks(text, forbiddenTerms);
    if (leaks.length > 0) {
      errors.push(
        `PII/secret leak detected in ${name}: ${leaks.map((l) => l.rule).join(", ")}`,
      );
    }
  }

  return { ok: errors.length === 0, errors, proof };
}
