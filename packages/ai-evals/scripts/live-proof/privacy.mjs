import { createHash, randomBytes } from "node:crypto";
import path from "node:path";

/** Throws if candidatePath resolves to targetDir itself or any path inside targetDir. */
export function assertOutsideDirectory(
  candidatePath,
  targetDir,
  label = "--private-meta-file",
) {
  const resolvedDir = path.resolve(targetDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedDir, resolvedCandidate);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    throw new Error(
      `${label} must be located outside --out-dir so private metadata is never written into the exported bundle.`,
    );
  }
}

/** Reject any unrecognized keys on strict config/metadata objects. */
export function assertOnlyAllowedKeys(obj, allowedKeys, contextLabel) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`${contextLabel} must be a JSON object.`);
  }
  const unknown = Object.keys(obj).filter((k) => !allowedKeys.has(k));
  if (unknown.length > 0) {
    throw new Error(
      `Unrecognized key(s) in ${contextLabel}: ${unknown.join(", ")}`,
    );
  }
}

const PROFILE_PII_COLUMNS = [
  "first_name",
  "last_name",
  "middle_name",
  "full_name",
  "preferred_display_name",
  "email",
  "secondary_email",
  "application_identity_preferred_email",
  "phone",
  "backup_phone",
  "application_identity_preferred_phone",
  "street_address",
  "postal_code",
  "date_of_birth",
  "linkedin_url",
  "github_url",
  "portfolio_url",
  "personal_website_url",
];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function generatePrivateSalt() {
  return randomBytes(32).toString("hex");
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

export function collectForbiddenProfileTerms(db) {
  const exists = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='profile' LIMIT 1",
      )
      .get(),
  );
  if (!exists) return [];
  const cols = new Set(
    db
      .prepare('PRAGMA table_info("profile")')
      .all()
      .map((row) => String(row.name)),
  );
  const selected = PROFILE_PII_COLUMNS.filter((c) => cols.has(c));
  if (selected.length === 0) return [];
  const rows = db.prepare(`SELECT ${selected.join(", ")} FROM profile`).all();
  const terms = new Set();
  for (const row of rows) {
    for (const col of selected) {
      const value = row[col];
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (trimmed.length >= 3) terms.add(trimmed);
    }
  }
  return [...terms];
}

function collectDecodedStrings(value, out) {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDecodedStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectDecodedStrings(v, out);
    }
  }
}

function extractScanSurfaces(text) {
  const surfaces = [text];
  // Unescape JSON backslash sequences (e.g. C:\\Users\\...) even in non-JSON text
  if (text.includes("\\\\")) {
    surfaces.push(text.replace(/\\\\/g, "\\"));
  }
  const trimmed = text.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      const decoded = [];
      collectDecodedStrings(parsed, decoded);
      if (decoded.length > 0) surfaces.push(decoded.join("\n"));
    } catch {
      /* not JSON */
    }
  }
  return surfaces;
}

const REGEX_RULES = [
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
    regex: /(?:[A-Za-z]:\\Users\\|\/Users\/|\/home\/)[^\s"',`]+/gi,
  },
];

function matchesForbiddenTerm(surface, term) {
  const clean = String(term ?? "").trim();
  if (clean.length < 3) return -1;
  // Use word-boundary matching for short/alphanumeric terms (e.g. short names or postal codes)
  // so common report words like "Quality" never false-trigger on a short name.
  const useWordBoundary = clean.length < 8 || /^[A-Za-z0-9_-]+$/.test(clean);
  if (useWordBoundary) {
    const re = new RegExp(
      `(?<![A-Za-z0-9_])${escapeRegex(clean)}(?![A-Za-z0-9_])`,
      "i",
    );
    const match = re.exec(surface);
    return match ? match.index : -1;
  }
  return surface.toLowerCase().indexOf(clean.toLowerCase());
}

export function scanTextForLeaks(text, extraForbiddenTerms = []) {
  const leaks = [];
  const seen = new Set();
  const surfaces = extractScanSurfaces(String(text ?? ""));

  for (const surface of surfaces) {
    for (const { rule, regex } of REGEX_RULES) {
      regex.lastIndex = 0;
      const match = regex.exec(surface);
      if (match && !seen.has(rule)) {
        seen.add(rule);
        leaks.push({
          rule,
          excerptLength: match[0].length,
          index: match.index,
        });
      }
    }

    for (const term of extraForbiddenTerms) {
      const idx = matchesForbiddenTerm(surface, term);
      if (idx !== -1 && !seen.has(`forbidden_profile_term:${term.length}`)) {
        seen.add(`forbidden_profile_term:${term.length}`);
        leaks.push({
          rule: "forbidden_profile_term",
          excerptLength: String(term).trim().length,
          index: idx,
        });
      }
    }
  }

  return leaks;
}

const ALLOWED_ATS_TIERS = new Set([
  "supported_ats",
  "anti_bot_ats",
  "unknown_other_ats",
]);

const ALLOWED_ATS_FAMILIES = new Set([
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
]);

const ALLOWED_APP_STATES = new Set([
  "queued",
  "running",
  "needs_you",
  "ready",
  "submitting",
  "submitted",
  "stopped",
  "failed",
  "uncertain",
]);

/** Explicit field/type allowlist for apps.csv rows so raw DB text can never enter export. */
export function allowlistAppRow(row) {
  const atsTier = ALLOWED_ATS_TIERS.has(row.ats_tier)
    ? row.ats_tier
    : "unknown_other_ats";
  const atsFamily = ALLOWED_ATS_FAMILIES.has(row.ats_family)
    ? row.ats_family
    : "Custom/Other";
  const state = ALLOWED_APP_STATES.has(row.state) ? row.state : "stopped";
  const hex16 = (v) =>
    typeof v === "string" && /^[a-f0-9]{16}$/.test(v) ? v : "0000000000000000";
  const bit = (v) => (v ? 1 : 0);
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  const spend =
    row.spend_usd === null ||
    row.spend_usd === undefined ||
    row.spend_usd === ""
      ? ""
      : Number.isFinite(Number(row.spend_usd))
        ? Number(row.spend_usd)
        : "";
  const day =
    typeof row.cohort_day_utc === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(row.cohort_day_utc)
      ? row.cohort_day_utc
      : "";

  return {
    app_hash: hex16(row.app_hash),
    job_hash: hex16(row.job_hash),
    ats_tier: atsTier,
    ats_family: atsFamily,
    state,
    started: bit(row.started),
    submitted: bit(row.submitted),
    hands_free: bit(row.hands_free),
    needs_you_count: count(row.needs_you_count),
    avoidable_needs_you_count: count(row.avoidable_needs_you_count),
    own_browser_handoff: bit(row.own_browser_handoff),
    own_browser_complete: bit(row.own_browser_complete),
    ready_resume_unused: bit(row.ready_resume_unused),
    audited: bit(row.audited),
    wrong_contact_identity: bit(row.wrong_contact_identity),
    spend_usd: spend,
    cohort_day_utc: day,
  };
}
