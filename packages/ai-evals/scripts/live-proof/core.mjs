import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  extractRecordPages,
  postingPagesMatch,
  selectEffectiveSendOutcomes,
} from "./ledger.mjs";
import {
  allowlistAppRow,
  assertOnlyAllowedKeys,
  assertOutsideDirectory,
  collectForbiddenProfileTerms,
  generatePrivateSalt,
  hashIdentifier,
  scanTextForLeaks,
  sha256Text,
} from "./privacy.mjs";

export const PROOF_SCHEMA_VERSION = 2;
const WILSON_Z_95 = 1.959963984540054;

export const SUPPORTED_ATS_FAMILIES = new Set([
  "Greenhouse",
  "Ashby",
  "Workday",
  "Factorial",
  "BambooHR",
  "Breezy",
  "iCIMS",
]);

export const ANTI_BOT_ATS_FAMILIES = new Set([
  "Lever",
  "JOIN",
  "Recruitee",
  "Workable",
  "SmartRecruiters",
]);

export const ATS_FAMILY_ORDER = [
  "Greenhouse",
  "Ashby",
  "Workday",
  "Factorial",
  "BambooHR",
  "Breezy",
  "iCIMS",
  "Lever",
  "JOIN",
  "Recruitee",
  "Workable",
  "SmartRecruiters",
  "Custom/Other",
];

const DEFAULT_THRESHOLDS_PATH = path.join(
  import.meta.dirname,
  "default-thresholds.json",
);

const ALLOWED_CONFIG_TOP_KEYS = new Set([
  "schemaVersion",
  "pricingPerMillionTokensUsd",
  "thresholds",
]);
const ALLOWED_PRICING_KEYS = new Set([
  "model",
  "input",
  "cachedInput",
  "output",
]);
const ALLOWED_THRESHOLD_KEYS = new Set([
  "minCohortStarts",
  "submitRateOverallMin",
  "submitRateSupportedAtsMin",
  "handsFreeRateOverallMin",
  "handsFreeRateOverallWilsonLowMin",
  "handsFreeRateSupportedAtsMin",
  "wrongContactIdentityRateMax",
  "auditCoverageMin",
  "duplicateSendCountMax",
  "uncertainSendCountMax",
  "ledgerParityMismatchCountMax",
  "avoidableNeedsYouRateMax",
  "closedJobWriterCallsMax",
  "readyResumeUnusedRateMax",
  "completeOwnBrowserHandoffsMin",
  "minQuickSearches",
  "minQuickSearchBoards",
  "quickSearchTtfrMedianMsMax",
  "maxTotalSpendUsd",
  "spendPerStartUsdMax",
  "spendPerSendUsdMax",
]);
const ALLOWED_PROOF_TOP_KEYS = new Set([
  "schemaVersion",
  "cohort",
  "thresholds",
  "metrics",
  "verdicts",
  "overallPass",
]);
const ALLOWED_COHORT_KEYS = new Set([
  "gitSha",
  "sinceIso",
  "untilIso",
  "rosterCount",
  "rosterSha256",
  "totalApplicationRows",
  "startedApplications",
  "closedApplications",
  "skippedApplications",
]);

export function loadDefaultConfig() {
  return JSON.parse(readFileSync(DEFAULT_THRESHOLDS_PATH, "utf8"));
}

export function loadThresholdsConfig(thresholdsFile) {
  const defaults = loadDefaultConfig();
  if (!thresholdsFile) return defaults;
  const custom = JSON.parse(readFileSync(thresholdsFile, "utf8"));
  if (!custom || typeof custom !== "object" || Array.isArray(custom)) {
    throw new Error(
      `Invalid thresholds config in ${thresholdsFile}: expected JSON object.`,
    );
  }
  const hasWrappedSections =
    "thresholds" in custom ||
    "pricingPerMillionTokensUsd" in custom ||
    "schemaVersion" in custom;
  if (hasWrappedSections) {
    assertOnlyAllowedKeys(custom, ALLOWED_CONFIG_TOP_KEYS, "thresholds file");
    if (custom.pricingPerMillionTokensUsd !== undefined) {
      assertOnlyAllowedKeys(
        custom.pricingPerMillionTokensUsd,
        ALLOWED_PRICING_KEYS,
        "pricingPerMillionTokensUsd",
      );
    }
    if (custom.thresholds !== undefined) {
      assertOnlyAllowedKeys(
        custom.thresholds,
        ALLOWED_THRESHOLD_KEYS,
        "thresholds",
      );
    }
  } else {
    assertOnlyAllowedKeys(custom, ALLOWED_THRESHOLD_KEYS, "thresholds");
  }
  return {
    schemaVersion: defaults.schemaVersion,
    pricingPerMillionTokensUsd: {
      ...defaults.pricingPerMillionTokensUsd,
      ...(custom.pricingPerMillionTokensUsd ?? {}),
    },
    thresholds: {
      ...defaults.thresholds,
      ...(hasWrappedSections ? (custom.thresholds ?? {}) : custom),
    },
  };
}

function round6(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Exact 95% Wilson score confidence interval.
 * Rejects impossible counts (k < 0, n < 0, k > n, non-integers) rather than clamping.
 */
export function wilsonInterval(numerator, denominator, z = WILSON_Z_95) {
  if (
    !Number.isInteger(numerator) ||
    !Number.isInteger(denominator) ||
    numerator < 0 ||
    denominator < 0 ||
    numerator > denominator
  ) {
    throw new RangeError(
      `Invalid Wilson counts: numerator=${String(numerator)}, denominator=${String(denominator)}`,
    );
  }
  if (denominator === 0) {
    return {
      numerator: 0,
      denominator: 0,
      rate: null,
      ciLow: null,
      ciHigh: null,
    };
  }
  const p = numerator / denominator;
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
    numerator,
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
    return new URL(url.trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function classifyAtsFamilyFromHost(host) {
  const h = String(host ?? "")
    .toLowerCase()
    .trim();
  if (!h) return "Custom/Other";
  if (h === "greenhouse.io" || h.endsWith(".greenhouse.io"))
    return "Greenhouse";
  if (h === "lever.co" || h.endsWith(".lever.co")) return "Lever";
  if (
    h.includes("myworkdayjobs.com") ||
    h.includes("myworkdaysite.com") ||
    h === "workday.com" ||
    h.endsWith(".workday.com")
  ) {
    return "Workday";
  }
  if (h === "ashbyhq.com" || h.endsWith(".ashbyhq.com")) return "Ashby";
  if (
    h === "factorial.es" ||
    h.endsWith(".factorial.es") ||
    h === "factorialhr.com" ||
    h.endsWith(".factorialhr.com") ||
    h === "factorial.co" ||
    h.endsWith(".factorial.co")
  ) {
    return "Factorial";
  }
  if (h === "smartrecruiters.com" || h.endsWith(".smartrecruiters.com")) {
    return "SmartRecruiters";
  }
  if (h === "recruitee.com" || h.endsWith(".recruitee.com")) return "Recruitee";
  if (h === "workable.com" || h.endsWith(".workable.com")) return "Workable";
  if (h === "join.com" || h.endsWith(".join.com")) return "JOIN";
  if (h === "bamboohr.com" || h.endsWith(".bamboohr.com")) return "BambooHR";
  if (h === "breezy.hr" || h.endsWith(".breezy.hr")) return "Breezy";
  if (
    h === "icims.com" ||
    h.endsWith(".icims.com") ||
    h === "icims.eu" ||
    h.endsWith(".icims.eu")
  ) {
    return "iCIMS";
  }
  return "Custom/Other";
}

export function atsTierForFamily(family, auditOverride = null) {
  if (
    auditOverride === "supported_ats" ||
    auditOverride === "anti_bot_ats" ||
    auditOverride === "unknown_other_ats"
  ) {
    return auditOverride;
  }
  if (ANTI_BOT_ATS_FAMILIES.has(family)) return "anti_bot_ats";
  if (SUPPORTED_ATS_FAMILIES.has(family)) return "supported_ats";
  return "unknown_other_ats";
}

export function classifyAts(urls, auditOverride = null) {
  for (const candidate of urls) {
    const host = extractHost(candidate);
    if (!host) continue;
    const family = classifyAtsFamilyFromHost(host);
    if (family !== "Custom/Other") {
      return { family, tier: atsTierForFamily(family, auditOverride) };
    }
  }
  return {
    family: "Custom/Other",
    tier: atsTierForFamily("Custom/Other", auditOverride),
  };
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

function queryAllIfTable(db, tableName, sql, params = []) {
  if (!tableExists(db, tableName)) return [];
  return db.prepare(sql).all(...params);
}

/**
 * Per packages/ai-providers/src/model-requests/model-token-usage.ts:12-17, outputTokens
 * (completion_tokens) ALREADY includes reasoningTokens. Never double-count.
 * Returns null when token usage is absent (unmeasured) rather than silent $0.
 */
export function estimateUsageSpendUsd(usageTotals, pricing) {
  if (!usageTotals || typeof usageTotals !== "object") return null;
  const hasInput =
    typeof usageTotals.inputTokens === "number" &&
    Number.isFinite(usageTotals.inputTokens);
  const hasOutput =
    typeof usageTotals.outputTokens === "number" &&
    Number.isFinite(usageTotals.outputTokens);
  if (!hasInput && !hasOutput) return null;
  const input = Math.max(0, Number(usageTotals.inputTokens ?? 0));
  const cached = Math.min(
    input,
    Math.max(0, Number(usageTotals.cachedInputTokens ?? 0)),
  );
  const uncachedInput = Math.max(0, input - cached);
  const output = Math.max(0, Number(usageTotals.outputTokens ?? 0));
  return (
    (uncachedInput * pricing.input +
      cached * pricing.cachedInput +
      output * pricing.output) /
    1_000_000
  );
}

export function loadRosterFile(rosterFile) {
  if (!rosterFile) return null;
  const raw = readFileSync(rosterFile, "utf8");
  const trimmed = raw.trim();
  let ids;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed.applicationIds ??
        parsed.appIds ??
        parsed.application_ids ??
        parsed.app_ids);
    if (!Array.isArray(list)) {
      throw new Error(
        `Invalid roster JSON in ${rosterFile}: expected array or { applicationIds: [...] }.`,
      );
    }
    ids = list.map((v) => Number(v));
  } else {
    ids = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => Number(line));
  }
  const uniqueIds = new Set();
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(
        `Invalid application ID in roster file ${rosterFile}: ${String(id)}`,
      );
    }
    uniqueIds.add(id);
  }
  const sorted = [...uniqueIds].sort((a, b) => a - b);
  return {
    ids: uniqueIds,
    count: sorted.length,
    sha256: sha256Text(sorted.join(",") + "\n"),
  };
}

/**
 * Normalize one audit entry from either M1 audit_115_sends.py snake_case format
 * or camelCase format. Never counts "unverifiable" or empty entries as audited.
 */
function normalizeAuditEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const appIdRaw =
    entry.applicationId ?? entry.application_id ?? entry.app_id ?? null;
  const jobIdRaw = entry.jobId ?? entry.job_id ?? null;
  const appId = appIdRaw != null ? Number(appIdRaw) : null;
  const jobId = jobIdRaw != null ? Number(jobIdRaw) : null;

  const classification =
    typeof entry.classification === "string"
      ? entry.classification.trim().toLowerCase()
      : null;

  const findings = Array.isArray(entry.findings)
    ? entry.findings
    : Array.isArray(entry.wrongContactFacts)
      ? entry.wrongContactFacts
      : Array.isArray(entry.issues)
        ? entry.issues
        : [];

  let verifiable = false;
  let wrongContact = false;

  if (classification === "unverifiable") {
    verifiable = false;
    wrongContact = false;
  } else if (
    classification === "wrong contact-or-identity" ||
    classification === "wrong_contact_or_identity"
  ) {
    verifiable = true;
    wrongContact = true;
  } else if (
    classification === "verified-clean" ||
    classification === "verified_clean"
  ) {
    verifiable = true;
    wrongContact = findings.length > 0;
  } else {
    const explicitVerifiable =
      typeof entry.verifiable === "boolean"
        ? entry.verifiable
        : typeof entry.audited === "boolean"
          ? entry.audited
          : null;
    const explicitWrong =
      typeof entry.wrongContactOrIdentityFact === "boolean"
        ? entry.wrongContactOrIdentityFact
        : typeof entry.wrong_fact === "boolean"
          ? entry.wrong_fact
          : Number(entry.wrongFactsCount ?? 0) > 0 || findings.length > 0
            ? true
            : null;
    if (explicitVerifiable === true) {
      verifiable = true;
      wrongContact = Boolean(explicitWrong);
    } else if (explicitVerifiable === false) {
      verifiable = false;
      wrongContact = false;
    } else if (explicitWrong !== null) {
      // Only treat as audited if an explicit verdict field was provided
      verifiable = true;
      wrongContact = explicitWrong;
    } else {
      verifiable = false;
      wrongContact = false;
    }
  }

  return {
    raw: entry,
    appId: Number.isFinite(appId) ? appId : null,
    jobId: Number.isFinite(jobId) ? jobId : null,
    verifiable,
    wrongContact,
    atsTier: entry.atsTier ?? entry.ats_tier ?? null,
    spendUsd: Number.isFinite(entry.spendUsd ?? entry.spend_usd)
      ? Number(entry.spendUsd ?? entry.spend_usd)
      : null,
    ownBrowserHandoff:
      typeof entry.ownBrowserHandoff === "boolean"
        ? entry.ownBrowserHandoff
        : null,
    ownBrowserComplete:
      typeof entry.ownBrowserComplete === "boolean"
        ? entry.ownBrowserComplete
        : null,
    answersFilledBeforeHandoff:
      typeof entry.answersFilledBeforeHandoff === "boolean"
        ? entry.answersFilledBeforeHandoff
        : null,
    readyResumeUnused:
      typeof entry.readyResumeUnused === "boolean"
        ? entry.readyResumeUnused
        : typeof entry.ready_resume_unused === "boolean"
          ? entry.ready_resume_unused
          : typeof entry.readyResumeUsed === "boolean"
            ? !entry.readyResumeUsed
            : typeof entry.ready_resume_used === "boolean"
              ? !entry.ready_resume_used
              : null,
  };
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
      : (raw.applications ?? raw.applicationAudits ?? raw.audits ?? []);
    for (const item of items) {
      const normalized = normalizeAuditEntry(item);
      if (!normalized) continue;
      if (normalized.appId !== null) appById.set(normalized.appId, normalized);
      if (normalized.jobId !== null)
        appByJobId.set(normalized.jobId, normalized);
    }
    if (!Array.isArray(raw) && raw && typeof raw === "object") {
      for (const item of raw.needsYouAudits ?? raw.needs_you_audits ?? []) {
        const tid = item?.taskId ?? item?.task_id;
        if (tid != null) needsYouById.set(Number(tid), item);
      }
      for (const sample of raw.quickSearchTtfr ?? raw.quick_search_ttfr ?? []) {
        if (typeof sample === "number" && Number.isFinite(sample)) {
          extraTtfrMs.push(sample);
        } else if (sample && typeof sample === "object") {
          const sid = sample.searchId ?? sample.search_id;
          const ms = sample.ttfrMs ?? sample.ttfr_ms;
          if (sid != null && Number.isFinite(ms)) {
            searchTtfrById.set(String(sid), Number(ms));
          } else if (Number.isFinite(ms)) {
            extraTtfrMs.push(Number(ms));
          }
        }
      }
      for (const call of raw.closedJobWriterCalls ??
        raw.closed_job_writer_calls ??
        []) {
        if (call != null) extraClosedJobWriterCalls.push(call);
      }
      const totalSpend = raw.totalSpendUsd ?? raw.total_spend_usd;
      if (Number.isFinite(totalSpend)) {
        explicitTotalSpendUsd =
          (explicitTotalSpendUsd ?? 0) + Number(totalSpend);
      }
    }
  }

  return {
    fileCount: files.length,
    appById,
    appByJobId,
    needsYouById,
    searchTtfrById,
    extraTtfrMs,
    extraClosedJobWriterCalls,
    explicitTotalSpendUsd,
  };
}

function leafLabel(question) {
  const s = String(question ?? "").trim();
  if (s.includes("—")) return s.split("—").at(-1).trim();
  return s;
}

/**
 * Real SQLite avoidable Needs you classification aligned with M1 scoreboard.py
 * and ApplicationQuestionAskReasonSchema (no_source | source_rejected | page_refused).
 */
export function classifyNeedsYouTask(
  task,
  {
    auditEntry = null,
    priorFormAnswerKeys = new Map(),
    isLinkedToApp = true,
    isLinkedToSource = false,
  } = {},
) {
  if (auditEntry) {
    if (typeof auditEntry.avoidable === "boolean") {
      return {
        avoidable: auditEntry.avoidable,
        reason: auditEntry.avoidable
          ? "audit_override_avoidable"
          : "audit_override_unavoidable",
      };
    }
    if (auditEntry.classification === "avoidable") {
      return { avoidable: true, reason: "audit_override_avoidable" };
    }
    if (auditEntry.classification === "unavoidable") {
      return { avoidable: false, reason: "audit_override_unavoidable" };
    }
  }

  const askReason = parseJsonSafe(task.ask_reason_json) ?? {};
  const arKind = String(askReason.kind ?? "")
    .trim()
    .toLowerCase();
  const prompt = String(task.prompt ?? "");
  const pl = prompt.toLowerCase();

  if (arKind === "source_rejected") {
    return { avoidable: true, reason: "legacy_source_rejected_verifier" };
  }
  if (arKind === "page_refused") {
    return { avoidable: true, reason: "page_refused_autofill_upload" };
  }
  if (!isLinkedToApp && !isLinkedToSource) {
    return { avoidable: true, reason: "orphaned_unlinked_task" };
  }

  // Composite (answer_key, country, site_origin) prior form_answers check
  if (task.kind === "question" && task.answer_key) {
    const compositeKey = `${String(task.answer_key)}\0${String(task.country ?? "")}\0${String(task.site_origin ?? "")}`;
    const firstSavedAt = priorFormAnswerKeys.get(compositeKey);
    if (
      firstSavedAt != null &&
      task.opened_at != null &&
      firstSavedAt < Number(task.opened_at)
    ) {
      return { avoidable: true, reason: "already_in_form_answers" };
    }
  }

  if (task.kind === "question") {
    if (
      /(?:e-?mail[\s-]*adresse|email address|location \(city\)|please enter your location|main technologies|highest degree|earliest start date)/i.test(
        pl,
      )
    ) {
      return { avoidable: true, reason: "known_profile_or_resume_fact" };
    }
    if (
      /autofill from resume|ihre nachricht \*|send the application by email/i.test(
        pl,
      )
    ) {
      return { avoidable: true, reason: "product_form_or_email_handling" };
    }
    if (["-", "yes", "no"].includes(prompt.trim().toLowerCase())) {
      return { avoidable: true, reason: "malformed_or_contextless_prompt" };
    }
    return { avoidable: false, reason: "genuine_missing_personal_fact" };
  }

  if (task.kind === "sign_in") {
    if (
      pl.includes("stopped early after reading") ||
      pl.includes("google needs you to finish this step")
    ) {
      return { avoidable: true, reason: "source_early_stop_or_generic_signin" };
    }
    return { avoidable: false, reason: "genuine_site_signin_or_account" };
  }

  if (task.kind === "captcha") {
    return { avoidable: false, reason: "genuine_antibot_or_captcha" };
  }
  if (task.kind === "mfa") {
    return { avoidable: false, reason: "genuine_mfa_code" };
  }
  return { avoidable: false, reason: "genuine_manual_requirement" };
}

function isOwnBrowserHandoff(appRow, tasks, execution, auditEntry) {
  if (
    auditEntry?.ownBrowserHandoff !== null &&
    auditEntry?.ownBrowserHandoff !== undefined
  ) {
    return auditEntry.ownBrowserHandoff;
  }
  if (execution?.blocker?.code === "browser_blocked") return true;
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
  if (execution && JSON.stringify(execution).includes('"own_browser"')) {
    return true;
  }
  return String(appRow.error ?? "").includes("own_browser");
}

/**
 * Own-browser handoff completeness aligned with M1 scoreboard.py inspect_handoff_completeness.
 */
function isOwnBrowserHandoffComplete(
  appRow,
  tasks,
  execution,
  review,
  resumeArtifact,
  auditEntry,
) {
  if (
    auditEntry?.ownBrowserComplete !== null &&
    auditEntry?.ownBrowserComplete !== undefined
  ) {
    return auditEntry.ownBrowserComplete;
  }
  const rv = review ?? {};
  const ra = resumeArtifact ?? {};
  const blk = execution?.blocker ?? {};
  const answers = Array.isArray(rv.answers) ? rv.answers : [];
  const attachments = Array.isArray(rv.attachments) ? rv.attachments : [];

  let hasName = false;
  let hasEmail = false;
  for (const entry of answers) {
    if (!entry || typeof entry !== "object") continue;
    const rawQ = String(
      entry.question ?? entry.fieldKey ?? entry.label ?? "",
    ).toLowerCase();
    const q = leafLabel(rawQ).toLowerCase();
    const val = String(entry.answer ?? entry.value ?? "").trim();
    if (!val) continue;
    if (
      (/\b(?:full name|first name|your name|name|nombre|vorname|nachname)\b/.test(
        q,
      ) ||
        /\bname\b.*\b(?:first|last|full)\b/.test(rawQ)) &&
      !/company|employer|preferred|school|university|agency/.test(q)
    ) {
      hasName = true;
    }
    if (/\b(?:e-?mail|correo)\b/.test(q) && val.includes("@")) {
      hasEmail = true;
    }
  }

  const hasAnswerSheet =
    (answers.length > 0 && hasName && hasEmail) ||
    auditEntry?.answersFilledBeforeHandoff === false;
  const hasResume =
    Boolean(String(ra.filePath ?? ra.pdfPath ?? "").trim()) ||
    attachments.some(
      (a) =>
        a &&
        typeof a === "object" &&
        Boolean(String(a.filePath ?? a.fileName ?? "").trim()),
    );
  const directUrl =
    tasks.find((t) => String(t.blocked_url ?? "").trim())?.blocked_url ||
    tasks.find((t) => String(t.page_url ?? "").trim())?.page_url ||
    String(rv.pageUrl ?? "").trim() ||
    String(blk.url ?? "").trim() ||
    String(appRow.apply_url ?? "").trim();

  return Boolean(hasAnswerSheet && hasResume && directUrl);
}

function normalizeFilePath(value) {
  return String(value ?? "")
    .trim()
    .replaceAll("\\", "/")
    .toLowerCase();
}

function fileBasenameLower(value) {
  const normalized = normalizeFilePath(value);
  return normalized ? path.posix.basename(normalized) : "";
}

function fileExtensionLower(fileName) {
  const base = fileBasenameLower(fileName);
  const match = /(\.[a-z0-9]+)$/i.exec(base);
  return match ? match[1].toLowerCase() : "";
}

function resumeFileStem(fileName) {
  return fileName.replace(/\.(?:pdf|docx?|rtf|txt)$/i, "");
}

function isReadyTailoredResume(resumeRow) {
  if (!resumeRow || resumeRow.state !== "ready") return false;
  const level = String(resumeRow.level ?? "")
    .trim()
    .toLowerCase();
  return level !== "original" && level !== "base";
}

function isOriginalResumeArtifact(resumeArtifact) {
  if (!resumeArtifact || typeof resumeArtifact !== "object") return false;
  const source = String(resumeArtifact.source ?? "")
    .trim()
    .toLowerCase();
  const level = String(resumeArtifact.level ?? "")
    .trim()
    .toLowerCase();
  return (
    source === "original_upload" || level === "original" || level === "base"
  );
}

function hasTailoredResumeArtifact(resumeArtifact, resumeRow) {
  if (!resumeArtifact || typeof resumeArtifact !== "object") return false;
  if (isOriginalResumeArtifact(resumeArtifact)) return false;
  const artifactPath = normalizeFilePath(
    resumeArtifact.filePath ?? resumeArtifact.pdfPath,
  );
  const artifactSha = String(resumeArtifact.sha256 ?? "")
    .trim()
    .toLowerCase();
  const artifactName = fileBasenameLower(
    resumeArtifact.fileName ?? artifactPath,
  );
  if (!artifactPath && !artifactSha && !artifactName) return false;
  const source = String(resumeArtifact.source ?? "")
    .trim()
    .toLowerCase();
  const readyPdfPath = normalizeFilePath(resumeRow?.pdf_path);
  if (
    source !== "tailored_export" &&
    readyPdfPath &&
    artifactPath &&
    readyPdfPath !== artifactPath
  ) {
    return false;
  }
  return true;
}

function isWordCopyResumeDocumentId(docId, artifactId) {
  return Boolean(artifactId && docId === `document_asset_${artifactId}_docx`);
}

function isExplicitNonResumeAttachment(attachment, artifactId) {
  const aDocId = String(attachment.documentId ?? "").trim();
  if (isWordCopyResumeDocumentId(aDocId, artifactId)) return false;
  const aDocIdLower = aDocId.toLowerCase();
  if (
    aDocIdLower &&
    aDocIdLower.startsWith("document_") &&
    aDocIdLower !== "document_resume" &&
    !aDocIdLower.startsWith("document_resume_")
  ) {
    return true;
  }
  const fieldLabel =
    `${attachment.field ?? ""} ${attachment.label ?? ""} ${attachment.fieldKey ?? ""}`
      .trim()
      .toLowerCase();
  if (
    fieldLabel &&
    /\b(?:cover[\s_-]*letter|motivation[\s_-]*letter|portfolio|transcript|certificate|writing[\s_-]*sample|work[\s_-]*sample|reference)\b/i.test(
      fieldLabel,
    ) &&
    !/\b(?:resume|cv|curriculum[\s_-]*vitae)\b/i.test(fieldLabel)
  ) {
    return true;
  }
  return false;
}

function attachmentMatchesReadyResume(attachment, expected) {
  const aDocId = String(attachment.documentId ?? "").trim();
  const aDocIdLower = aDocId.toLowerCase();
  // Explicitly non-resume documents (cover letters, assets, attachments) must never match via basename/stem.
  if (isExplicitNonResumeAttachment(attachment, expected.artifactId)) {
    return false;
  }

  const aSha = String(attachment.savedSha256 ?? "")
    .trim()
    .toLowerCase();
  const aPath = normalizeFilePath(attachment.filePath);
  const aName = fileBasenameLower(attachment.fileName ?? aPath);
  const aExt = fileExtensionLower(aName);
  const expectedExt = fileExtensionLower(
    expected.artifactFileName || expected.readyFileName,
  );
  const sameExtension = !aExt || !expectedExt || aExt === expectedExt;

  if (expected.artifactSha && aSha) {
    if (aSha === expected.artifactSha) return true;
    // Contradictory digest on the same extension (e.g. .pdf vs .pdf): fail closed immediately.
    if (sameExtension) return false;
  }

  if (
    expected.artifactId &&
    aDocId &&
    (aDocId === expected.artifactId ||
      aDocId === `document_resume_${expected.artifactId}` ||
      (isWordCopyResumeDocumentId(aDocId, expected.artifactId) &&
        (!aExt || aExt === ".docx" || aExt === ".doc")))
  ) {
    return true;
  }
  if (
    expected.artifactId &&
    aDocIdLower.startsWith("document_resume_") &&
    aDocId !== `document_resume_${expected.artifactId}`
  ) {
    return false;
  }

  if (!expected.expectsSpecificFile) {
    // Fail closed when neither pdf_path nor resumeArtifact metadata is present
    // (production uses document_resume_* for original_upload as well).
    return false;
  }

  if (expected.readyPdfPath && aPath && aPath === expected.readyPdfPath) {
    return true;
  }
  if (expected.readyFileName && aName && aName === expected.readyFileName) {
    return true;
  }
  if (expected.artifactPath && aPath && aPath === expected.artifactPath) {
    return true;
  }
  if (
    expected.artifactFileName &&
    aName &&
    aName === expected.artifactFileName
  ) {
    return true;
  }

  // Stem fallback only across format conversion (e.g. .pdf -> .docx) or when a digest is absent.
  const canUseStemFallback = !expected.artifactSha || !aSha || !sameExtension;
  if (canUseStemFallback) {
    const aStem = aName ? resumeFileStem(aName) : "";
    if (expected.readyStem && aStem && aStem === expected.readyStem) {
      return true;
    }
    if (expected.artifactStem && aStem && aStem === expected.artifactStem) {
      return true;
    }
  }
  return false;
}

function evaluateReadyResumeUsage({
  appRow,
  tasks = [],
  execution = null,
  review = null,
  resumeArtifact = null,
  auditEntry = null,
  resumeRow = null,
}) {
  if (!isReadyTailoredResume(resumeRow)) {
    return { eligible: false, used: false };
  }
  if (
    auditEntry?.readyResumeUnused !== null &&
    auditEntry?.readyResumeUnused !== undefined
  ) {
    return { eligible: true, used: !auditEntry.readyResumeUnused };
  }
  if (!appRow) {
    return { eligible: true, used: false };
  }

  const readyPdfPath = normalizeFilePath(resumeRow?.pdf_path);
  const readyFileName = fileBasenameLower(readyPdfPath);
  const artifactPath = normalizeFilePath(
    resumeArtifact?.filePath ?? resumeArtifact?.pdfPath,
  );
  const artifactFileName = fileBasenameLower(
    resumeArtifact?.fileName ?? artifactPath,
  );
  const artifactSha = String(resumeArtifact?.sha256 ?? "")
    .trim()
    .toLowerCase();
  const artifactId = String(resumeArtifact?.id ?? "").trim();

  const validAttachments = (
    Array.isArray(review?.attachments) ? review.attachments : []
  ).filter(
    (a) =>
      a &&
      typeof a === "object" &&
      Boolean(
        String(
          a.filePath ?? a.fileName ?? a.savedSha256 ?? a.documentId ?? "",
        ).trim(),
      ),
  );
  const resumeCandidateAttachments = validAttachments.filter(
    (attachment) => !isExplicitNonResumeAttachment(attachment, artifactId),
  );

  if (resumeCandidateAttachments.length > 0) {
    if (isOriginalResumeArtifact(resumeArtifact)) {
      return { eligible: true, used: false };
    }
    const expectsSpecificFile = Boolean(
      readyPdfPath ||
      readyFileName ||
      artifactPath ||
      artifactFileName ||
      artifactSha ||
      artifactId,
    );
    const expected = {
      readyPdfPath,
      readyFileName,
      readyStem: readyFileName ? resumeFileStem(readyFileName) : "",
      artifactPath,
      artifactFileName,
      artifactStem: artifactFileName ? resumeFileStem(artifactFileName) : "",
      artifactSha,
      artifactId,
      expectsSpecificFile,
    };
    const matched = resumeCandidateAttachments.some((attachment) =>
      attachmentMatchesReadyResume(attachment, expected),
    );
    return { eligible: true, used: matched };
  }

  // Exclude pre-upload stopped / closed / declined runs (no resume uploaded, even if a
  // non-resume document like a cover letter was present) from the ready_resume_unused
  // denominator, while stopped/failed runs that uploaded a wrong resume were already flagged above.
  const isPreUploadStoppedOrDeclined =
    appRow.state === "stopped" ||
    appRow.state === "closed" ||
    appRow.disposition === "skipped";
  if (isPreUploadStoppedOrDeclined) {
    return { eligible: false, used: false };
  }

  if (isOriginalResumeArtifact(resumeArtifact)) {
    return { eligible: true, used: false };
  }

  // ADR 0079 own_browser handoffs preserve the ready tailored resume path on the handoff card
  // even when anti-bot verification wiped uploads (attachments: [] or only non-resume docs).
  if (isOwnBrowserHandoff(appRow, tasks, execution, auditEntry)) {
    const hasCardTailoredResume =
      hasTailoredResumeArtifact(resumeArtifact, resumeRow) &&
      Boolean(artifactPath);
    return { eligible: true, used: hasCardTailoredResume };
  }

  // Fail closed for submitted / non-own_browser runs without a matching resume attachment;
  // genuinely upload-free submitted forms are attested explicitly via audit readyResumeUsed: true.
  return { eligible: true, used: false };
}

export function evaluateThresholds(metrics, thresholds, cohort) {
  const rows = [];
  const check = ({
    id,
    label,
    value,
    ci = null,
    comparator,
    threshold,
    format = "pct",
    required = true,
  }) => {
    let verdict;
    if (value === null || value === undefined) {
      verdict = required ? "FAIL" : "NOT_APPLICABLE";
    } else if (comparator === ">=") {
      verdict = value >= threshold ? "PASS" : "FAIL";
    } else if (comparator === ">") {
      verdict = value > threshold ? "PASS" : "FAIL";
    } else {
      verdict = value <= threshold ? "PASS" : "FAIL";
    }
    rows.push({
      id,
      label,
      value,
      ci,
      comparator,
      threshold,
      format,
      required,
      verdict,
    });
  };

  check({
    id: "cohort_min_starts",
    label: "Cohort started applications",
    value: cohort.startedApplications,
    comparator: ">=",
    threshold: Math.max(1, Number(thresholds.minCohortStarts ?? 1)),
    format: "count",
    required: true,
  });
  check({
    id: "submit_rate_overall",
    label: "Submit rate (overall)",
    value: metrics.submitRate.overall.rate,
    ci: metrics.submitRate.overall,
    comparator: ">=",
    threshold: thresholds.submitRateOverallMin,
    required: true,
  });
  check({
    id: "submit_rate_supported_ats",
    label: "Submit rate (supported ATS)",
    value: metrics.submitRate.supportedAts.rate,
    ci: metrics.submitRate.supportedAts,
    comparator: ">=",
    threshold: thresholds.submitRateSupportedAtsMin,
    required: true,
  });
  check({
    id: "hands_free_rate_overall",
    label: "Hands-free rate (overall)",
    value: metrics.handsFreeRate.overall.rate,
    ci: metrics.handsFreeRate.overall,
    comparator: ">=",
    threshold: thresholds.handsFreeRateOverallMin,
    required: true,
  });
  if (typeof thresholds.handsFreeRateOverallWilsonLowMin === "number") {
    check({
      id: "hands_free_rate_overall_wilson_low",
      label: "Hands-free 95% Wilson lower bound",
      value: metrics.handsFreeRate.overall.ciLow,
      ci: metrics.handsFreeRate.overall,
      comparator: ">",
      threshold: thresholds.handsFreeRateOverallWilsonLowMin,
      required: true,
    });
  }
  check({
    id: "hands_free_rate_supported_ats",
    label: "Hands-free rate (supported ATS)",
    value: metrics.handsFreeRate.supportedAts.rate,
    ci: metrics.handsFreeRate.supportedAts,
    comparator: ">=",
    threshold: thresholds.handsFreeRateSupportedAtsMin,
    required: true,
  });
  check({
    id: "wrong_contact_identity_rate",
    label: "Wrong contact/identity facts",
    value: metrics.factAudit.wrongContactIdentity.rate,
    ci: metrics.factAudit.wrongContactIdentity,
    comparator: "<=",
    threshold: thresholds.wrongContactIdentityRateMax,
    required: true,
  });
  check({
    id: "audit_coverage",
    label: "Fact audit coverage",
    value: metrics.factAudit.auditCoverage.rate,
    ci: metrics.factAudit.auditCoverage,
    comparator: ">=",
    threshold: thresholds.auditCoverageMin,
    required: true,
  });
  check({
    id: "duplicate_sends",
    label: "Duplicate sends (same + cross-job)",
    value: metrics.sendLedger.duplicateSends.numerator,
    ci: metrics.sendLedger.duplicateSends,
    comparator: "<=",
    threshold: thresholds.duplicateSendCountMax,
    format: "count",
    required: true,
  });
  check({
    id: "uncertain_sends",
    label: "Uncertain sends",
    value: metrics.sendLedger.uncertainSends.numerator,
    ci: metrics.sendLedger.uncertainSends,
    comparator: "<=",
    threshold: thresholds.uncertainSendCountMax,
    format: "count",
    required: true,
  });
  check({
    id: "ledger_parity_mismatches",
    label: "Send-ledger parity mismatches",
    value: metrics.sendLedger.parityMismatches.numerator,
    ci: metrics.sendLedger.parityMismatches,
    comparator: "<=",
    threshold: thresholds.ledgerParityMismatchCountMax,
    format: "count",
    required: true,
  });
  check({
    id: "avoidable_needs_you_rate",
    label: "Avoidable Needs you rate",
    value: metrics.avoidableNeedsYou.rate,
    ci: metrics.avoidableNeedsYou,
    comparator: "<=",
    threshold: thresholds.avoidableNeedsYouRateMax,
    required: false,
  });
  check({
    id: "closed_job_writer_calls",
    label: "Closed-job post-closure writer calls",
    value: metrics.closedJobWriterCalls.numerator,
    ci: metrics.closedJobWriterCalls,
    comparator: "<=",
    threshold: thresholds.closedJobWriterCallsMax,
    format: "count",
    required: true,
  });
  check({
    id: "ready_resume_unused_rate",
    label: "Ready-resume unused rate",
    value: metrics.readyResumeUnused.rate,
    ci: metrics.readyResumeUnused,
    comparator: "<=",
    threshold: thresholds.readyResumeUnusedRateMax,
    required: false,
  });
  check({
    id: "complete_own_browser_handoffs",
    label: "Complete own_browser handoffs",
    value: metrics.ownBrowserHandoffsComplete.rate,
    ci: metrics.ownBrowserHandoffsComplete,
    comparator: ">=",
    threshold: thresholds.completeOwnBrowserHandoffsMin,
    required: false,
  });
  if (
    typeof thresholds.minQuickSearches === "number" &&
    thresholds.minQuickSearches > 0
  ) {
    check({
      id: "min_quick_searches",
      label: "Quick Search sample count",
      value: metrics.quickSearchTtfr.sampleCount,
      comparator: ">=",
      threshold: thresholds.minQuickSearches,
      format: "count",
      required: true,
    });
  }
  if (
    typeof thresholds.minQuickSearchBoards === "number" &&
    thresholds.minQuickSearchBoards > 0
  ) {
    check({
      id: "min_quick_search_boards",
      label: "Quick Search distinct boards",
      value: metrics.quickSearchTtfr.boardsCount,
      comparator: ">=",
      threshold: thresholds.minQuickSearchBoards,
      format: "count",
      required: true,
    });
  }
  check({
    id: "quick_search_ttfr_median_ms",
    label: "Quick Search TTFR median",
    value: metrics.quickSearchTtfr.medianMs,
    comparator: "<=",
    threshold: thresholds.quickSearchTtfrMedianMsMax,
    format: "ms",
    required:
      typeof thresholds.minQuickSearches === "number" &&
      thresholds.minQuickSearches > 0,
  });
  if (typeof thresholds.maxTotalSpendUsd === "number") {
    check({
      id: "max_total_spend_usd",
      label: "Total measured cohort spend",
      value: metrics.spend.totalMeasuredSpendUsd,
      comparator: "<=",
      threshold: thresholds.maxTotalSpendUsd,
      format: "usd",
      required: true,
    });
  }
  check({
    id: "spend_per_start_usd",
    label: "Spend per measured start",
    value: metrics.spend.spendPerStartUsd,
    comparator: "<=",
    threshold: thresholds.spendPerStartUsdMax,
    format: "usd",
    required: true,
  });
  check({
    id: "spend_per_send_usd",
    label: "Spend per measured send",
    value: metrics.spend.spendPerSendUsd,
    comparator: "<=",
    threshold: thresholds.spendPerSendUsdMax,
    format: "usd",
    required: true,
  });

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
    `- **Window (by queued_at):** \`${cohort.sinceIso ?? "unbounded"}\` to \`${cohort.untilIso ?? "unbounded"}\``,
    `- **Roster Filter:** ${cohort.rosterCount !== null ? `${cohort.rosterCount} frozen IDs (sha256: \`${cohort.rosterSha256.slice(0, 12)}\`)` : "none"}`,
    `- **Cohort Started Applications:** ${cohort.startedApplications} (total cohort rows: ${cohort.totalApplicationRows}, closed: ${cohort.closedApplications}, skipped: ${cohort.skippedApplications})`,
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
    `| Unknown/Other ATS | ${formatPct(metrics.submitRate.unknownOtherAts.rate)} | ${formatCi(metrics.submitRate.unknownOtherAts)} | ${formatPct(metrics.handsFreeRate.unknownOtherAts.rate)} | ${formatCi(metrics.handsFreeRate.unknownOtherAts)} |`,
    "",
    "## ATS Family Breakdown",
    "",
    "| ATS Family | Tier | Starts | Submit Rate | Hands-Free Rate |",
    "| --- | --- | ---: | --- | --- |",
  );

  for (const family of ATS_FAMILY_ORDER) {
    const fam = metrics.byAtsFamily[family];
    if (!fam || fam.submitRate.denominator === 0) continue;
    lines.push(
      `| ${family} | ${fam.tier} | ${fam.submitRate.denominator} | ${formatCi(fam.submitRate)} | ${formatCi(fam.handsFreeRate)} |`,
    );
  }

  lines.push(
    "",
    "## Ledger, Search & Spend Summary",
    "",
    `- **Same-job duplicate sends:** ${metrics.sendLedger.sameJobDuplicateCount}`,
    `- **Cross-job posting-page duplicate sends:** ${metrics.sendLedger.crossJobDuplicateCount}`,
    `- **Uncertain sends:** ${formatCi(metrics.sendLedger.uncertainSends)}`,
    `- **Ledger parity mismatches:** ${formatCi(metrics.sendLedger.parityMismatches)}`,
    `- **Quick Search TTFR (${metrics.quickSearchTtfr.source}):** n=${metrics.quickSearchTtfr.sampleCount}, boards=${metrics.quickSearchTtfr.boardsCount}, median=${metrics.quickSearchTtfr.medianMs === null ? "N/A" : `${Math.round(metrics.quickSearchTtfr.medianMs)} ms`}, p95=${metrics.quickSearchTtfr.p95Ms === null ? "N/A" : `${Math.round(metrics.quickSearchTtfr.p95Ms)} ms`}`,
    `- **Spend (${metrics.spend.pricingModel}):** measured=${metrics.spend.measuredApps}/${metrics.spend.startedApplications} starts (unmeasured=${metrics.spend.unmeasuredApps}), total=${metrics.spend.totalMeasuredSpendUsd === null ? "UNMEASURED" : `$${metrics.spend.totalMeasuredSpendUsd.toFixed(4)}`}, per start=${metrics.spend.spendPerStartUsd === null ? "UNMEASURED" : `$${metrics.spend.spendPerStartUsd.toFixed(4)}`}, per send=${metrics.spend.spendPerSendUsd === null ? "UNMEASURED" : `$${metrics.spend.spendPerSendUsd.toFixed(4)}`}`,
    "",
  );
  return lines.join("\n");
}

const CSV_HEADERS = [
  "app_hash",
  "job_hash",
  "ats_tier",
  "ats_family",
  "state",
  "started",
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

function csvCell(value) {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

export function renderAppsCsv(sanitizedRows) {
  const lines = [CSV_HEADERS.join(",")];
  for (const raw of sanitizedRows) {
    const row = allowlistAppRow(raw);
    lines.push(CSV_HEADERS.map((h) => csvCell(row[h])).join(","));
  }
  return lines.join("\n") + "\n";
}

export function parseAppsCsv(csvText) {
  const lines = csvText.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length === 0) throw new Error("apps.csv is empty.");
  const header = lines[0].split(",");
  if (JSON.stringify(header) !== JSON.stringify(CSV_HEADERS)) {
    throw new Error("apps.csv header mismatch.");
  }
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = lines[i].split(",");
    if (cells.length !== CSV_HEADERS.length) {
      throw new Error(`apps.csv malformed row ${i + 1}.`);
    }
    const obj = {};
    for (let c = 0; c < CSV_HEADERS.length; c += 1) {
      obj[CSV_HEADERS[c]] = cells[c];
    }
    rows.push(obj);
  }
  return rows;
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
  rosterFile = null,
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
  const roster = loadRosterFile(rosterFile);
  const effectiveSalt = salt ?? generatePrivateSalt();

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

    const sourceLinkedTaskIds = new Set(
      queryAllIfTable(
        db,
        "source_needs_you",
        "SELECT task_id FROM source_needs_you",
      ).map((r) => Number(r.task_id)),
    );

    const tasksById = new Map();
    const tasksByApp = new Map();
    const appIdsByTask = new Map();
    for (const row of queryAllIfTable(
      db,
      "needs_you",
      "SELECT * FROM needs_you ORDER BY id ASC",
    )) {
      tasksById.set(Number(row.id), row);
    }
    for (const link of queryAllIfTable(
      db,
      "application_needs_you",
      "SELECT application_id, attempt, field_key, task_id FROM application_needs_you",
    )) {
      const appId = Number(link.application_id);
      const taskId = Number(link.task_id);
      const task = tasksById.get(taskId);
      if (task) {
        const list = tasksByApp.get(appId) ?? [];
        if (!list.some((t) => Number(t.id) === taskId)) list.push(task);
        tasksByApp.set(appId, list);
      }
      const appsForTask = appIdsByTask.get(taskId) ?? new Set();
      appsForTask.add(appId);
      appIdsByTask.set(taskId, appsForTask);
    }

    // Composite (answer_key, country, site_origin) prior form answers
    const priorFormAnswerKeys = new Map();
    for (const row of queryAllIfTable(
      db,
      "form_answers",
      `SELECT answer_key, COALESCE(country, '') AS country, COALESCE(site_origin, '') AS site_origin,
              MIN(updated_at) AS first_saved_at
       FROM form_answers
       GROUP BY answer_key, COALESCE(country, ''), COALESCE(site_origin, '')`,
    )) {
      const compositeKey = `${String(row.answer_key)}\0${String(row.country)}\0${String(row.site_origin)}`;
      priorFormAnswerKeys.set(compositeKey, Number(row.first_saved_at));
    }

    const resumesByJob = new Map();
    for (const row of queryAllIfTable(db, "resumes", "SELECT * FROM resumes")) {
      resumesByJob.set(Number(row.job_id), row);
    }

    // Resolve effective send outcomes via #656 send_keys + selectEffectiveSendOutcomes
    const rawSendOutcomes = queryAllIfTable(
      db,
      "send_outcomes",
      "SELECT rowid AS row_order, id, job_id, value FROM send_outcomes ORDER BY rowid ASC",
    ).map((row) => {
      const parsed = parseJsonSafe(row.value) ?? {};
      return {
        id: String(row.id),
        jobId: String(row.job_id),
        outcome: String(parsed.outcome ?? ""),
        idempotencyKey: parsed.idempotencyKey ?? null,
        preflightId: parsed.preflightId ?? null,
        attemptedAt: parsed.attemptedAt ?? null,
        verifiedAt: parsed.verifiedAt ?? null,
        evidence: Array.isArray(parsed.evidence) ? parsed.evidence : [],
        rowOrder: Number(row.row_order),
        item: {
          id: String(row.id),
          jobId: String(row.job_id),
          parsed,
        },
      };
    });

    const sendKeys = queryAllIfTable(
      db,
      "send_keys",
      "SELECT id, idempotency_key, preflight_id, value FROM send_keys",
    ).map((row) => {
      const parsed = parseJsonSafe(row.value) ?? {};
      return {
        idempotencyKey: parsed.idempotencyKey ?? row.idempotency_key ?? null,
        preflightId: parsed.preflightId ?? row.preflight_id ?? null,
        outcomeId: parsed.outcomeId ?? null,
        outcome: parsed.outcome ?? null,
      };
    });

    const effectiveOutcomes = selectEffectiveSendOutcomes(
      rawSendOutcomes,
      sendKeys,
    );

    const effectiveOutcomesByJob = new Map();
    const effectiveOutcomesByAppRecordId = new Map();
    for (const eff of effectiveOutcomes) {
      const jList = effectiveOutcomesByJob.get(eff.jobId) ?? [];
      jList.push(eff);
      effectiveOutcomesByJob.set(eff.jobId, jList);

      const recId = eff.parsed?.applicationRecordId;
      if (typeof recId === "string" && recId.trim()) {
        const aList = effectiveOutcomesByAppRecordId.get(recId.trim()) ?? [];
        aList.push(eff);
        effectiveOutcomesByAppRecordId.set(recId.trim(), aList);
      }
    }

    // Build global map of submitted posting pages across ALL submitted apps for cross-job dedupe
    const allSubmittedPagesByJob = new Map();
    for (const app of appRows) {
      if (app.state !== "submitted") continue;
      const pages = extractRecordPages({
        outcome: parseJsonSafe(app.submission_outcome_json),
        execution: parseJsonSafe(app.execution_json),
        review: parseJsonSafe(app.review_json),
      });
      if (pages.length === 0) continue;
      const existing =
        allSubmittedPagesByJob.get(Number(app.job_id)) ?? new Set();
      for (const p of pages) existing.add(p);
      allSubmittedPagesByJob.set(Number(app.job_id), existing);
    }

    // Strict cohort membership: queued_at window + optional frozen roster
    const cohortApps = appRows.filter((row) => {
      if (roster && !roster.ids.has(Number(row.id))) return false;
      return inWindow(Number(row.queued_at), sinceMs, untilMs);
    });

    const cohortJobIds = new Set(cohortApps.map((a) => Number(a.job_id)));
    const cohortAppByJobId = new Map(
      cohortApps.map((a) => [Number(a.job_id), a]),
    );

    const strata = {
      overall: { starts: 0, submitted: 0, handsFree: 0 },
      supportedAts: { starts: 0, submitted: 0, handsFree: 0 },
      antiBotAts: { starts: 0, submitted: 0, handsFree: 0 },
      unknownOtherAts: { starts: 0, submitted: 0, handsFree: 0 },
    };
    const byFamilyCounts = Object.fromEntries(
      ATS_FAMILY_ORDER.map((family) => [
        family,
        {
          starts: 0,
          submitted: 0,
          handsFree: 0,
          tier: atsTierForFamily(family),
        },
      ]),
    );

    let closedApplications = 0;
    let skippedApplications = 0;

    let auditMatchedEntries = 0;
    let auditedSubmittedCount = 0;
    let submittedAuditDenom = 0;
    let wrongContactCount = 0;

    let sameJobDuplicateCount = 0;
    let crossJobDuplicateCount = 0;
    let uncertainSendCount = 0;
    let parityMismatchCount = 0;
    let ledgerCheckedCount = 0;

    const cohortNeedsYouTaskMap = new Map();

    let ownBrowserTotal = 0;
    let ownBrowserCompleteCount = 0;

    let measuredSpendApps = 0;
    let unmeasuredSpendApps = 0;
    let totalMeasuredSpendUsd = 0;
    let measuredSubmittedCount = 0;

    for (const app of cohortApps) {
      const appId = Number(app.id);
      const jobId = Number(app.job_id);
      const auditEntry =
        audits.appById.get(appId) ?? audits.appByJobId.get(jobId) ?? null;
      if (auditEntry) auditMatchedEntries += 1;

      const tasks = tasksByApp.get(appId) ?? [];
      const execution = parseJsonSafe(app.execution_json);
      const review = parseJsonSafe(app.review_json);
      const outcomeObj = parseJsonSafe(app.submission_outcome_json);
      const resumeArtifact = parseJsonSafe(app.resume_artifact_json);
      const resumeRow = resumesByJob.get(jobId) ?? null;

      // URL priority matches scoreboard.py infer_app_ats_and_host
      const urls = [
        review?.pageUrl,
        ...(Array.isArray(outcomeObj?.evidence)
          ? outcomeObj.evidence.map((e) => e?.destination?.origin)
          : []),
        execution?.blocker?.url,
        app.apply_url,
        app.job_url,
        ...(originsByApp.get(appId) ?? []),
      ].filter(Boolean);

      const { family: atsFamily, tier: atsTier } = classifyAts(
        urls,
        auditEntry?.atsTier ?? null,
      );
      const stratumKey =
        atsTier === "anti_bot_ats"
          ? "antiBotAts"
          : atsTier === "supported_ats"
            ? "supportedAts"
            : "unknownOtherAts";

      if (Number(app.posting_closed ?? 0) === 1) closedApplications += 1;
      if (app.disposition === "skipped") skippedApplications += 1;

      // Keep EVERY claimed/started application in denominator (never drop closed or skipped declines),
      // while excluding never-claimed pre-start cancellations (queued or stopped with attempt === 0).
      const isStarted =
        Number(app.attempt ?? 0) > 0 ||
        (app.state !== "queued" && app.state !== "stopped");
      const isSubmitted = app.state === "submitted";
      const isHandsFree =
        isSubmitted && tasks.length === 0 && Number(app.person_send ?? 0) === 0;

      if (isStarted) {
        strata.overall.starts += 1;
        strata[stratumKey].starts += 1;
        byFamilyCounts[atsFamily].starts += 1;
        if (isSubmitted) {
          strata.overall.submitted += 1;
          strata[stratumKey].submitted += 1;
          byFamilyCounts[atsFamily].submitted += 1;
        }
        if (isHandsFree) {
          strata.overall.handsFree += 1;
          strata[stratumKey].handsFree += 1;
          byFamilyCounts[atsFamily].handsFree += 1;
        }
      }

      // Fact audit & coverage (over submitted cohort apps; never counts "unverifiable")
      const isVerifiablyAudited = Boolean(auditEntry?.verifiable === true);
      const hasWrongContact = Boolean(
        isVerifiablyAudited && auditEntry?.wrongContact === true,
      );
      if (isSubmitted) {
        submittedAuditDenom += 1;
        if (isVerifiablyAudited) {
          auditedSubmittedCount += 1;
          if (hasWrongContact) wrongContactCount += 1;
        }
      }

      // Cohort-scoped effective send ledger checks
      const appRecordId = `application_${appId}`;
      const appScopedOutcomes =
        effectiveOutcomesByAppRecordId.get(appRecordId) ??
        (effectiveOutcomesByJob.get(String(jobId)) ?? []).filter((eff) => {
          if (
            app.submission_outcome_id &&
            eff.id === app.submission_outcome_id
          ) {
            return true;
          }
          const ts = Date.parse(
            eff.parsed?.verifiedAt ?? eff.parsed?.attemptedAt ?? "",
          );
          return Number.isFinite(ts)
            ? inWindow(ts, sinceMs, untilMs)
            : sinceMs === null && untilMs === null;
        });

      const effectiveSubmitted = appScopedOutcomes.filter(
        (o) => o.parsed?.outcome === "submitted",
      );
      const effectiveUncertain = appScopedOutcomes.filter(
        (o) => o.parsed?.outcome === "outcome_uncertain",
      );

      if (
        isSubmitted ||
        app.state === "uncertain" ||
        appScopedOutcomes.length > 0
      ) {
        ledgerCheckedCount += 1;
        if (effectiveSubmitted.length > 1) {
          sameJobDuplicateCount += effectiveSubmitted.length - 1;
        }
        // Count unresolved effective outcome_uncertain keys independently of applications.state
        // so unsettled ledger keys are counted even when the application row is failed/stopped.
        const appUncertainCount = Math.max(
          app.state === "uncertain" ? 1 : 0,
          effectiveUncertain.length,
        );
        uncertainSendCount += appUncertainCount;
        const submittedWithoutLedger =
          isSubmitted && effectiveSubmitted.length === 0;
        const uncertainWithConfirmedLedger =
          app.state === "uncertain" && effectiveSubmitted.length > 0;
        const uncertainWithoutLedger =
          app.state === "uncertain" && effectiveUncertain.length === 0;
        // Never let an unrelated not_submitted on another key hide an unsettled outcome_uncertain key
        const unsettledUncertainKeyMismatch =
          effectiveUncertain.length > 0 &&
          effectiveSubmitted.length === 0 &&
          app.state !== "uncertain";

        if (
          submittedWithoutLedger ||
          uncertainWithConfirmedLedger ||
          uncertainWithoutLedger ||
          unsettledUncertainKeyMismatch
        ) {
          parityMismatchCount += 1;
        }
      }

      // Cross-job duplicate send detection by posting page (recordPages)
      if (isSubmitted) {
        const myPages = allSubmittedPagesByJob.get(jobId);
        if (myPages && myPages.size > 0) {
          let crossJobDup = false;
          for (const [
            otherJobId,
            otherPages,
          ] of allSubmittedPagesByJob.entries()) {
            if (otherJobId === jobId) continue;
            // Avoid double-counting symmetric pair inside the same cohort: only count for higher job_id
            // when both are in cohort; if other is pre-cohort, always count this cohort repeat.
            if (cohortJobIds.has(otherJobId) && otherJobId > jobId) continue;
            for (const p1 of myPages) {
              for (const p2 of otherPages) {
                if (postingPagesMatch(p1, p2)) {
                  crossJobDup = true;
                  break;
                }
              }
              if (crossJobDup) break;
            }
            if (crossJobDup) break;
          }
          if (crossJobDup) crossJobDuplicateCount += 1;
        }
      }

      // Avoidable Needs you per app + unique cohort task tracking
      let appAvoidableNeedsYou = 0;
      for (const task of tasks) {
        const tid = Number(task.id);
        const taskAudit = audits.needsYouById.get(tid) ?? null;
        const classified = classifyNeedsYouTask(task, {
          auditEntry: taskAudit,
          priorFormAnswerKeys,
          isLinkedToApp: true,
          isLinkedToSource: sourceLinkedTaskIds.has(tid),
        });
        if (!cohortNeedsYouTaskMap.has(tid)) {
          cohortNeedsYouTaskMap.set(tid, classified);
        }
        if (classified.avoidable) appAvoidableNeedsYou += 1;
      }

      // Own-browser handoff detection & completeness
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
          execution,
          review,
          resumeArtifact,
          auditEntry,
        );
        if (appOwnBrowserComplete) ownBrowserCompleteCount += 1;
      }

      // Ready-resume unused flag for this app (if eligible ready tailored resume)
      const readyResumeEval = evaluateReadyResumeUsage({
        appRow: app,
        tasks,
        execution,
        review,
        resumeArtifact,
        auditEntry,
        resumeRow,
      });
      const appReadyResumeUnused = Boolean(
        readyResumeEval.eligible && !readyResumeEval.used,
      );

      // Spend: audit override or deepseek-v4.1-flash token cost (no reasoningTokens double-count)
      // Unknown / missing usage remains null (unmeasured), NEVER silent $0.
      const appSpendUsd =
        auditEntry?.spendUsd !== null && auditEntry?.spendUsd !== undefined
          ? auditEntry.spendUsd
          : estimateUsageSpendUsd(
              execution?.applyUsageTotals,
              config.pricingPerMillionTokensUsd,
            );

      if (isStarted) {
        if (appSpendUsd !== null) {
          measuredSpendApps += 1;
          totalMeasuredSpendUsd += appSpendUsd;
          if (isSubmitted) measuredSubmittedCount += 1;
        } else {
          unmeasuredSpendApps += 1;
        }
      }

      sanitizedAppRows.push(
        allowlistAppRow({
          app_hash: hashIdentifier(effectiveSalt, "app", appId),
          job_hash: hashIdentifier(effectiveSalt, "job", jobId),
          ats_tier: atsTier,
          ats_family: atsFamily,
          state: app.state,
          started: isStarted ? 1 : 0,
          submitted: isSubmitted ? 1 : 0,
          hands_free: isHandsFree ? 1 : 0,
          needs_you_count: tasks.length,
          avoidable_needs_you_count: appAvoidableNeedsYou,
          own_browser_handoff: appOwnBrowser ? 1 : 0,
          own_browser_complete: appOwnBrowserComplete ? 1 : 0,
          ready_resume_unused: appReadyResumeUnused ? 1 : 0,
          audited: isVerifiablyAudited ? 1 : 0,
          wrong_contact_identity: hasWrongContact ? 1 : 0,
          spend_usd: appSpendUsd === null ? "" : round6(appSpendUsd),
          cohort_day_utc: new Date(Number(app.queued_at))
            .toISOString()
            .slice(0, 10),
        }),
      );
    }

    // Fail closed if an audit file was supplied and matched 0 cohort applications
    if (
      audits.fileCount > 0 &&
      cohortApps.length > 0 &&
      auditMatchedEntries === 0
    ) {
      throw new Error(
        `Audit file(s) matched 0 of ${cohortApps.length} cohort applications. Check --since-iso/--until-iso/--roster-file or app_id/applicationId format.`,
      );
    }

    // Include unlinked orphan needs_you tasks opened inside the cohort window (only when no roster filter restricts scope)
    if (!roster) {
      for (const [tid, task] of tasksById.entries()) {
        if (cohortNeedsYouTaskMap.has(tid)) continue;
        const linkedToApp = (appIdsByTask.get(tid)?.size ?? 0) > 0;
        const linkedToSource = sourceLinkedTaskIds.has(tid);
        if (
          !linkedToApp &&
          !linkedToSource &&
          inWindow(Number(task.opened_at), sinceMs, untilMs)
        ) {
          const taskAudit = audits.needsYouById.get(tid) ?? null;
          cohortNeedsYouTaskMap.set(
            tid,
            classifyNeedsYouTask(task, {
              auditEntry: taskAudit,
              priorFormAnswerKeys,
              isLinkedToApp: false,
              isLinkedToSource: false,
            }),
          );
        }
      }
    }

    const needsYouTotal = cohortNeedsYouTaskMap.size;
    let avoidableNeedsYouCount = 0;
    for (const entry of cohortNeedsYouTaskMap.values()) {
      if (entry.avoidable) avoidableNeedsYouCount += 1;
    }

    // Ready-resume unused aligned with M1 scoreboard: all eligible cohort ready tailored resumes
    // (excluding intentional level="original" and pre-upload stopped/declined runs), deduplicated per job_id.
    const cohortReadyResumeJobs = new Map();
    for (const [jid, rRow] of resumesByJob.entries()) {
      if (!isReadyTailoredResume(rRow)) continue;
      if (roster) {
        if (!cohortJobIds.has(jid)) continue;
      } else if (
        !cohortJobIds.has(jid) &&
        !inWindow(Number(rRow.updated_at), sinceMs, untilMs)
      ) {
        continue;
      }
      cohortReadyResumeJobs.set(jid, rRow);
    }
    let readyResumeEligibleCount = 0;
    let readyResumeUnusedCount = 0;
    for (const [jid, rRow] of cohortReadyResumeJobs.entries()) {
      const app = cohortAppByJobId.get(jid) ?? null;
      if (!app) {
        readyResumeEligibleCount += 1;
        readyResumeUnusedCount += 1;
        continue;
      }
      const appId = Number(app.id);
      const auditEntry =
        audits.appById.get(appId) ?? audits.appByJobId.get(jid) ?? null;
      const evalResult = evaluateReadyResumeUsage({
        appRow: app,
        tasks: tasksByApp.get(appId) ?? [],
        execution: parseJsonSafe(app.execution_json),
        review: parseJsonSafe(app.review_json),
        resumeArtifact: parseJsonSafe(app.resume_artifact_json),
        auditEntry,
        resumeRow: rRow,
      });
      if (!evalResult.eligible) continue;
      readyResumeEligibleCount += 1;
      if (!evalResult.used) readyResumeUnusedCount += 1;
    }

    // Closed-job writer calls: deduplicated per job_id, counting ONLY post-closure writes (r.updated_at >= closure_at)
    const closedJobRows = queryAllIfTable(
      db,
      "jobs",
      `SELECT j.id, j.stage_at, j.hide_owner, j.stage_note,
              r.state AS resume_state, r.updated_at AS resume_updated_at, r.draft_json AS resume_draft_json
       FROM jobs j
       LEFT JOIN resumes r ON r.job_id = j.id
       WHERE j.hide_owner = 'closed_listing'
          OR j.stage_note LIKE 'Closed:%'
       GROUP BY j.id`,
    ).filter((row) => {
      if (roster && !cohortJobIds.has(Number(row.id))) return false;
      return inWindow(Number(row.stage_at), sinceMs, untilMs);
    });

    let closedJobWriterCallCount = 0;
    for (const row of closedJobRows) {
      const closureAt = Number(row.stage_at);
      const resumeUpdatedAt =
        row.resume_updated_at != null ? Number(row.resume_updated_at) : null;
      const wroteAfterClosure =
        resumeUpdatedAt !== null &&
        resumeUpdatedAt >= closureAt &&
        row.resume_state != null &&
        row.resume_state !== "queued" &&
        (row.resume_draft_json != null ||
          row.resume_state === "ready" ||
          row.resume_state === "writing");
      if (wroteAfterClosure) closedJobWriterCallCount += 1;
    }
    closedJobWriterCallCount += audits.extraClosedJobWriterCalls.length;
    const closedJobDenom =
      closedJobRows.length + audits.extraClosedJobWriterCalls.length;

    // Quick Search TTFR median: prefer trace/audit samples; otherwise DB first scored Fit result (fit_score >= 0)
    let ttfrSource = "trace_or_audit";
    const quickTtfrSamples = [...audits.extraTtfrMs];
    const searchRows = queryAllIfTable(
      db,
      "searches",
      "SELECT id, settings_json, started_at, finished_at FROM searches ORDER BY started_at ASC",
    ).filter((row) => inWindow(Number(row.started_at), sinceMs, untilMs));

    const hasJobsTable = tableExists(db, "jobs");
    const firstScoredStmt = hasJobsTable
      ? db.prepare(
          "SELECT MIN(found_at) AS first_found_at FROM jobs WHERE found_by = ? AND fit_score >= 0 AND found_at >= ?",
        )
      : null;
    const quickBoardsSet = new Set();
    const hasSearchSources = tableExists(db, "search_sources");
    const searchSourcesStmt = hasSearchSources
      ? db.prepare(
          "SELECT DISTINCT source_id FROM search_sources WHERE search_id = ?",
        )
      : null;
    const jobSourceLabelsStmt = hasJobsTable
      ? db.prepare("SELECT DISTINCT source_label FROM jobs WHERE found_by = ?")
      : null;

    let usedDbProxy = false;
    for (const search of searchRows) {
      const settings = parseJsonSafe(search.settings_json);
      if (settings?.depth !== "quick") continue;
      if (searchSourcesStmt) {
        for (const r of searchSourcesStmt.all(search.id)) {
          if (r.source_id != null) quickBoardsSet.add(String(r.source_id));
        }
      }
      if (jobSourceLabelsStmt && quickBoardsSet.size === 0) {
        for (const r of jobSourceLabelsStmt.all(search.id)) {
          if (r.source_label != null)
            quickBoardsSet.add(String(r.source_label));
        }
      }
      if (audits.searchTtfrById.has(String(search.id))) {
        quickTtfrSamples.push(audits.searchTtfrById.get(String(search.id)));
        continue;
      }
      const firstRow = firstScoredStmt?.get(search.id, search.started_at);
      if (firstRow?.first_found_at != null) {
        const delta =
          Number(firstRow.first_found_at) - Number(search.started_at);
        if (delta >= 0) {
          quickTtfrSamples.push(delta);
          usedDbProxy = true;
        }
      }
    }
    if (
      usedDbProxy &&
      audits.extraTtfrMs.length === 0 &&
      audits.searchTtfrById.size === 0
    ) {
      ttfrSource = "db_first_scored_found_at_proxy";
    } else if (usedDbProxy) {
      ttfrSource = "mixed_trace_and_db_proxy";
    } else if (quickTtfrSamples.length === 0) {
      ttfrSource = "unmeasured";
    }
    quickTtfrSamples.sort((a, b) => a - b);

    const hasSpendData =
      audits.explicitTotalSpendUsd !== null || measuredSpendApps > 0;
    const finalTotalSpendUsd = hasSpendData
      ? round6(audits.explicitTotalSpendUsd ?? totalMeasuredSpendUsd)
      : null;
    const spendStartDenom =
      audits.explicitTotalSpendUsd !== null
        ? strata.overall.starts
        : measuredSpendApps;
    const spendSendDenom =
      audits.explicitTotalSpendUsd !== null
        ? strata.overall.submitted
        : measuredSubmittedCount;
    const spendPerStartUsd =
      finalTotalSpendUsd !== null && spendStartDenom > 0
        ? round6(finalTotalSpendUsd / spendStartDenom)
        : null;
    const spendPerSendUsd =
      finalTotalSpendUsd !== null && spendSendDenom > 0
        ? round6(finalTotalSpendUsd / spendSendDenom)
        : null;

    const totalDuplicateCount = sameJobDuplicateCount + crossJobDuplicateCount;
    const byAtsFamily = Object.fromEntries(
      ATS_FAMILY_ORDER.map((family) => {
        const c = byFamilyCounts[family];
        return [
          family,
          {
            tier: c.tier,
            submitRate: wilsonInterval(c.submitted, c.starts),
            handsFreeRate: wilsonInterval(c.handsFree, c.starts),
          },
        ];
      }),
    );

    const cohort = {
      gitSha,
      sinceIso,
      untilIso,
      rosterCount: roster ? roster.count : null,
      rosterSha256: roster ? roster.sha256 : null,
      totalApplicationRows: cohortApps.length,
      startedApplications: strata.overall.starts,
      closedApplications,
      skippedApplications,
    };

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
        unknownOtherAts: wilsonInterval(
          strata.unknownOtherAts.submitted,
          strata.unknownOtherAts.starts,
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
        unknownOtherAts: wilsonInterval(
          strata.unknownOtherAts.handsFree,
          strata.unknownOtherAts.starts,
        ),
      },
      byAtsFamily,
      factAudit: {
        wrongContactIdentity: wilsonInterval(
          wrongContactCount,
          auditedSubmittedCount,
        ),
        auditCoverage: wilsonInterval(
          auditedSubmittedCount,
          submittedAuditDenom,
        ),
      },
      sendLedger: {
        sameJobDuplicateCount,
        crossJobDuplicateCount,
        duplicateSends: wilsonInterval(
          totalDuplicateCount,
          Math.max(strata.overall.submitted, totalDuplicateCount),
        ),
        uncertainSends: wilsonInterval(
          uncertainSendCount,
          Math.max(strata.overall.starts, uncertainSendCount),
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
        readyResumeEligibleCount,
      ),
      ownBrowserHandoffsComplete: wilsonInterval(
        ownBrowserCompleteCount,
        ownBrowserTotal,
      ),
      quickSearchTtfr: {
        source: ttfrSource,
        sampleCount: quickTtfrSamples.length,
        boardsCount: quickBoardsSet.size,
        medianMs: computeMedian(quickTtfrSamples),
        p95Ms: computePercentile(quickTtfrSamples, 95),
        samplesMs: quickTtfrSamples.map(round6),
      },
      spend: {
        pricingModel:
          config.pricingPerMillionTokensUsd.model ?? "deepseek-v4.1-flash",
        pricingPerMillionTokensUsd: {
          input: config.pricingPerMillionTokensUsd.input,
          cachedInput: config.pricingPerMillionTokensUsd.cachedInput,
          output: config.pricingPerMillionTokensUsd.output,
        },
        startedApplications: strata.overall.starts,
        measuredApps: measuredSpendApps,
        unmeasuredApps: unmeasuredSpendApps,
        measurementCoverage: wilsonInterval(
          measuredSpendApps,
          strata.overall.starts,
        ),
        submittedCount: strata.overall.submitted,
        measuredSubmittedCount,
        totalMeasuredSpendUsd: finalTotalSpendUsd,
        spendPerStartUsd,
        spendPerSendUsd,
      },
    };

    const evaluated = evaluateThresholds(metrics, config.thresholds, cohort);
    proof = {
      schemaVersion: PROOF_SCHEMA_VERSION,
      cohort,
      thresholds: config.thresholds,
      metrics,
      verdicts: evaluated.rows,
      overallPass: evaluated.overallPass,
    };
  } finally {
    db.close();
  }

  return { proof, sanitizedAppRows, forbiddenTerms, salt: effectiveSalt };
}

export function generateProofArtifacts({
  dbPath,
  auditFiles = [],
  rosterFile = null,
  sinceIso = null,
  untilIso = null,
  gitSha = "unknown",
  thresholdsFile = null,
  outDir,
  salt = null,
  privateMetaFile = null,
  extraForbiddenTerms = [],
}) {
  if (!outDir) throw new Error("--out-dir is required.");
  if (privateMetaFile) {
    assertOutsideDirectory(privateMetaFile, outDir, "--private-meta-file");
  }
  const {
    proof,
    sanitizedAppRows,
    forbiddenTerms,
    salt: usedSalt,
  } = computeCohortProof({
    dbPath,
    auditFiles,
    rosterFile,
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

  if (privateMetaFile) {
    mkdirSync(path.dirname(privateMetaFile), { recursive: true });
    writeFileSync(
      privateMetaFile,
      JSON.stringify(
        { salt: usedSalt, schemaVersion: PROOF_SCHEMA_VERSION },
        null,
        2,
      ) + "\n",
      { encoding: "utf8", mode: 0o600 },
    );
  }

  return { proof, files: allToScan };
}

function stripHashColumns(csvRows) {
  return csvRows.map(({ app_hash: _a, job_hash: _j, ...rest }) => rest);
}

function validateCsvAgainstProof(csvRows, proof) {
  const errors = [];
  if (csvRows.length !== proof.cohort.totalApplicationRows) {
    errors.push(
      `apps.csv row count (${csvRows.length}) does not match proof.json totalApplicationRows (${proof.cohort.totalApplicationRows})`,
    );
  }
  let started = 0;
  let submitted = 0;
  let handsFree = 0;
  let supportedStarts = 0;
  let supportedSubmitted = 0;
  let antiBotStarts = 0;
  let antiBotSubmitted = 0;
  let unknownStarts = 0;
  let unknownSubmitted = 0;
  let auditedSubmitted = 0;
  let wrongContact = 0;
  let ownBrowser = 0;
  let ownBrowserComplete = 0;
  let measuredStarts = 0;

  for (const row of csvRows) {
    const isStarted = row.started === "1";
    const isSubmitted = row.submitted === "1";
    const isHf = row.hands_free === "1";
    if (isStarted) {
      started += 1;
      if (row.ats_tier === "supported_ats") supportedStarts += 1;
      else if (row.ats_tier === "anti_bot_ats") antiBotStarts += 1;
      else unknownStarts += 1;
      if (row.spend_usd !== "") measuredStarts += 1;
    }
    if (isSubmitted) {
      submitted += 1;
      if (row.ats_tier === "supported_ats") supportedSubmitted += 1;
      else if (row.ats_tier === "anti_bot_ats") antiBotSubmitted += 1;
      else unknownSubmitted += 1;
      if (row.audited === "1") {
        auditedSubmitted += 1;
        if (row.wrong_contact_identity === "1") wrongContact += 1;
      }
    }
    if (isHf) handsFree += 1;
    if (row.own_browser_handoff === "1") {
      ownBrowser += 1;
      if (row.own_browser_complete === "1") ownBrowserComplete += 1;
    }
  }

  const m = proof.metrics;
  const checkEq = (label, actual, expected) => {
    if (actual !== expected) {
      errors.push(
        `apps.csv parity mismatch for ${label}: csv=${actual}, proof=${expected}`,
      );
    }
  };
  checkEq("startedApplications", started, proof.cohort.startedApplications);
  checkEq(
    "submitRate.overall.numerator",
    submitted,
    m.submitRate.overall.numerator,
  );
  checkEq(
    "submitRate.overall.denominator",
    started,
    m.submitRate.overall.denominator,
  );
  checkEq(
    "submitRate.supportedAts.denominator",
    supportedStarts,
    m.submitRate.supportedAts.denominator,
  );
  checkEq(
    "submitRate.supportedAts.numerator",
    supportedSubmitted,
    m.submitRate.supportedAts.numerator,
  );
  checkEq(
    "submitRate.antiBotAts.denominator",
    antiBotStarts,
    m.submitRate.antiBotAts.denominator,
  );
  checkEq(
    "submitRate.antiBotAts.numerator",
    antiBotSubmitted,
    m.submitRate.antiBotAts.numerator,
  );
  checkEq(
    "submitRate.unknownOtherAts.denominator",
    unknownStarts,
    m.submitRate.unknownOtherAts.denominator,
  );
  checkEq(
    "submitRate.unknownOtherAts.numerator",
    unknownSubmitted,
    m.submitRate.unknownOtherAts.numerator,
  );
  checkEq(
    "handsFreeRate.overall.numerator",
    handsFree,
    m.handsFreeRate.overall.numerator,
  );
  checkEq(
    "factAudit.auditCoverage.numerator",
    auditedSubmitted,
    m.factAudit.auditCoverage.numerator,
  );
  checkEq(
    "factAudit.wrongContactIdentity.numerator",
    wrongContact,
    m.factAudit.wrongContactIdentity.numerator,
  );
  checkEq(
    "ownBrowserHandoffsComplete.denominator",
    ownBrowser,
    m.ownBrowserHandoffsComplete.denominator,
  );
  checkEq(
    "ownBrowserHandoffsComplete.numerator",
    ownBrowserComplete,
    m.ownBrowserHandoffsComplete.numerator,
  );
  checkEq("spend.measuredApps", measuredStarts, m.spend.measuredApps);

  return errors;
}

function recomputeAndCompareMetrics(proof) {
  const errors = [];
  const checkWilson = (name, obj) => {
    try {
      const expected = wilsonInterval(obj.numerator, obj.denominator);
      if (
        expected.rate !== obj.rate ||
        expected.ciLow !== obj.ciLow ||
        expected.ciHigh !== obj.ciHigh
      ) {
        errors.push(`Wilson mismatch for ${name}`);
      }
    } catch (err) {
      errors.push(`Invalid Wilson counts for ${name}: ${err.message}`);
    }
  };

  const m = proof.metrics;
  checkWilson("submitRate.overall", m.submitRate.overall);
  checkWilson("submitRate.supportedAts", m.submitRate.supportedAts);
  checkWilson("submitRate.antiBotAts", m.submitRate.antiBotAts);
  checkWilson("submitRate.unknownOtherAts", m.submitRate.unknownOtherAts);
  checkWilson("handsFreeRate.overall", m.handsFreeRate.overall);
  checkWilson("handsFreeRate.supportedAts", m.handsFreeRate.supportedAts);
  checkWilson("handsFreeRate.antiBotAts", m.handsFreeRate.antiBotAts);
  checkWilson("handsFreeRate.unknownOtherAts", m.handsFreeRate.unknownOtherAts);
  for (const family of ATS_FAMILY_ORDER) {
    if (m.byAtsFamily?.[family]) {
      checkWilson(
        `byAtsFamily.${family}.submitRate`,
        m.byAtsFamily[family].submitRate,
      );
      checkWilson(
        `byAtsFamily.${family}.handsFreeRate`,
        m.byAtsFamily[family].handsFreeRate,
      );
    }
  }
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
  checkWilson("spend.measurementCoverage", m.spend.measurementCoverage);

  const expectedMedian = computeMedian(m.quickSearchTtfr.samplesMs ?? []);
  const expectedP95 = computePercentile(m.quickSearchTtfr.samplesMs ?? [], 95);
  if (
    expectedMedian !== m.quickSearchTtfr.medianMs ||
    expectedP95 !== m.quickSearchTtfr.p95Ms ||
    (m.quickSearchTtfr.samplesMs ?? []).length !== m.quickSearchTtfr.sampleCount
  ) {
    errors.push("Quick Search TTFR recomputation mismatch");
  }

  const reEvaluated = evaluateThresholds(m, proof.thresholds, proof.cohort);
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
  rosterFile = null,
  thresholdsFile = null,
  salt = null,
  privateMetaFile = null,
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

  // 1. Verify MANIFEST.sha256 exact match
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
    if (expectedManifestEntries.has(match[2])) {
      errors.push(`Duplicate MANIFEST.sha256 entry for ${match[2]}`);
      continue;
    }
    expectedManifestEntries.set(match[2], match[1]);
  }
  const expectedNames = ["PROOF.md", "apps.csv", "proof.json"];
  if (expectedManifestEntries.size !== expectedNames.length) {
    errors.push("MANIFEST.sha256 entry count mismatch");
  }
  for (const name of expectedNames) {
    const expectedHash = expectedManifestEntries.get(name);
    if (!expectedHash) {
      errors.push(`MANIFEST.sha256 missing entry for ${name}`);
    } else if (sha256Text(contents[name]) !== expectedHash) {
      errors.push(`MANIFEST.sha256 hash mismatch for ${name}`);
    }
  }

  // 2. Parse proof.json & apps.csv, validate internal consistency and PROOF.md
  let proof;
  try {
    proof = JSON.parse(contents["proof.json"]);
    assertOnlyAllowedKeys(proof, ALLOWED_PROOF_TOP_KEYS, "proof.json");
    assertOnlyAllowedKeys(proof.cohort, ALLOWED_COHORT_KEYS, "proof.cohort");
    assertOnlyAllowedKeys(
      proof.thresholds,
      ALLOWED_THRESHOLD_KEYS,
      "proof.thresholds",
    );
  } catch (error) {
    errors.push(`Invalid proof.json: ${error.message}`);
    return { ok: false, errors };
  }

  let parsedCsvRows = [];
  try {
    parsedCsvRows = parseAppsCsv(contents["apps.csv"]);
    errors.push(...validateCsvAgainstProof(parsedCsvRows, proof));
  } catch (error) {
    errors.push(`Invalid apps.csv: ${error.message}`);
  }

  errors.push(...recomputeAndCompareMetrics(proof));
  const rerenderedMd = renderProofMarkdown(proof);
  if (rerenderedMd !== contents["PROOF.md"]) {
    errors.push("PROOF.md does not match script-rendered output of proof.json");
  }

  // 3. Full DB regeneration comparison when --db is supplied
  let forbiddenTerms = [...extraForbiddenTerms];
  if (dbPath) {
    const resolvedSalt =
      salt ??
      (privateMetaFile && existsSync(privateMetaFile)
        ? JSON.parse(readFileSync(privateMetaFile, "utf8")).salt
        : null);
    const recomputed = computeCohortProof({
      dbPath,
      auditFiles,
      rosterFile,
      sinceIso: proof.cohort?.sinceIso ?? null,
      untilIso: proof.cohort?.untilIso ?? null,
      gitSha: proof.cohort?.gitSha ?? "unknown",
      thresholdsFile,
      salt: resolvedSalt,
    });
    forbiddenTerms = [...recomputed.forbiddenTerms, ...extraForbiddenTerms];
    if (
      JSON.stringify(recomputed.proof.cohort) !== JSON.stringify(proof.cohort)
    ) {
      errors.push(
        "Recomputed SQLite cohort metadata does not match proof.json",
      );
    }
    if (
      JSON.stringify(recomputed.proof.metrics) !== JSON.stringify(proof.metrics)
    ) {
      errors.push("Recomputed SQLite/audit metrics do not match proof.json");
    }
    if (
      thresholdsFile &&
      JSON.stringify(recomputed.proof.thresholds) !==
        JSON.stringify(proof.thresholds)
    ) {
      errors.push("Thresholds in proof.json do not match --thresholds-file");
    }
    const regenCsvText = renderAppsCsv(recomputed.sanitizedAppRows);
    const regenCsvRows = parseAppsCsv(regenCsvText);
    if (resolvedSalt) {
      if (regenCsvText !== contents["apps.csv"]) {
        errors.push("Regenerated apps.csv does not match bundle apps.csv");
      }
    } else if (
      JSON.stringify(stripHashColumns(regenCsvRows)) !==
      JSON.stringify(stripHashColumns(parsedCsvRows))
    ) {
      errors.push("Regenerated apps.csv rows do not match bundle apps.csv");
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

export { scanTextForLeaks, hashIdentifier };
