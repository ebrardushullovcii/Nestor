import { tableHasRows } from "../open-database";
import type { DatabaseSync } from "node:sqlite";
import { isNonPostingApplyUrl } from "../../postings/non-posting-urls";

// Most saved URL keys are ordinary posting links. Only parse possible
// non-postings, using the very same URL rules as discovery and the ledger.
const NON_POSTING_URL_CANDIDATE_RE =
  /oops|404|not[_-]?found|error=|blog|log[_-]?in|sign[_-]?in|sign[_-]?up|log[_-]?out|auth|register|session|step[_-]?\d|applications|applied|userhome|jobtasks|account\.|accounts\.|sso\./iu;

function isReconcileNonPostingUrl(raw: unknown): number {
  if (typeof raw !== "string" || !NON_POSTING_URL_CANDIDATE_RE.test(raw)) {
    return 0;
  }
  const url = raw.trim();
  return Number(
    isNonPostingApplyUrl(url.includes("://") ? url : `https://${url}`),
  );
}

const HEX_32_RE = /^[0-9a-f]{32}$/iu;

const UUID_36_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The posting's own address, for one that ends in its application form. */
function withoutApplicationEnd(base: string): string {
  if (base.toLowerCase().endsWith("/application")) {
    let slashes = 0;
    for (let i = 0; i < base.length; i += 1) {
      if (base.charCodeAt(i) === 47) slashes += 1;
    }
    if (slashes >= 3) {
      return base.slice(0, -12).replace(/\/+$/u, "");
    }
  }
  return base;
}

/** Lower case up to the last part, which may be a posting id where case counts. */
function withLowerCaseHost(base: string): string {
  const lastSlash = base.lastIndexOf("/");
  if (lastSlash < 0) {
    return `${base.toLowerCase()}/`;
  }
  const head = base.slice(0, lastSlash + 1).toLowerCase();
  const tail = base.slice(lastSlash + 1);
  const normalizedTail =
    (tail.length === 32 && HEX_32_RE.test(tail)) ||
    (tail.length === 36 && UUID_36_RE.test(tail))
      ? tail.toLowerCase()
      : tail;
  return `${head}${normalizedTail}`;
}

/**
 * Rebuilds a legacy mixed-case or trailing `/application` url:/alias: key to
 * match canonical `normalizeUrl`, returning null when already normalized.
 */
function reconcileNormJobKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const hashIdx = raw.indexOf("#");
  if (hashIdx >= 0) {
    const afterHash = raw[hashIdx + 1];
    if (afterHash === "/" || afterHash === "!") return null;
  }
  const lower = raw.toLowerCase();
  const hasWww = lower.startsWith("url:www.") || lower.startsWith("alias:www.");
  const alreadyNormal =
    raw === lower &&
    !hasWww &&
    !lower.includes("/application") &&
    hashIdx < 0 &&
    !raw.endsWith("/");
  if (alreadyNormal) return null;
  const prefix = raw.startsWith("alias:") ? "alias:" : "url:";
  const rest = raw.slice(prefix.length);
  const restHash = rest.indexOf("#");
  const body = restHash >= 0 ? rest.slice(0, restHash) : rest;
  const qIdx = body.indexOf("?");
  const base = withoutApplicationEnd(
    (qIdx >= 0 ? body.slice(0, qIdx) : body)
      .replace(/^www\.(?=[^/])/iu, "")
      .replace(/\/+$/u, ""),
  );
  const query = qIdx >= 0 ? body.slice(qIdx) : "";
  const rebuilt = `${prefix}${withLowerCaseHost(base)}${query}`;
  return rebuilt !== raw ? rebuilt : null;
}

const RECONCILE_JUNK_APPLY_URLS_SQL = `
-- 6a. Clear generic non-posting login/auth/error/blog apply_url values back to NULL
-- and drop their junk url:/alias: job_keys without touching valid job urls.
UPDATE jobs
SET apply_url = NULL
WHERE apply_url IS NOT NULL
  AND is_reconcile_non_posting_url(apply_url) = 1;

UPDATE job_sightings
SET apply_url = NULL
WHERE apply_url IS NOT NULL
  AND is_reconcile_non_posting_url(apply_url) = 1;

DELETE FROM job_keys
WHERE (
    (key >= 'url:' AND key < 'url;')
    OR (key >= 'alias:' AND key < 'alias;')
  )
  AND is_reconcile_non_posting_url(CASE WHEN key LIKE 'alias:%' THEN substr(key, 7) ELSE substr(key, 5) END) = 1
  AND NOT EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.id = job_keys.job_id
      AND lower(trim(CASE
        WHEN lower(trim(j.url)) LIKE 'https://%' THEN substr(trim(j.url), 9)
        WHEN lower(trim(j.url)) LIKE 'http://%' THEN substr(trim(j.url), 8)
        ELSE trim(j.url)
      END, '/')) = lower(trim(
        CASE WHEN job_keys.key LIKE 'alias:%' THEN substr(job_keys.key, 7) ELSE substr(job_keys.key, 5) END,
        '/'
      ))
  );
`;

function reconcileMixedCaseJobKeys(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT k.key AS old_key, reconcile_norm_job_key(k.key) AS norm_key, k.job_id,
         CASE j.stage
           WHEN 'applied' THEN 5
           WHEN 'resume' THEN 4
           WHEN 'shortlisted' THEN 3
           WHEN 'found' THEN 2
           ELSE CASE WHEN j.hide_owner = 'person' OR j.hide_owner IS NULL THEN 1 ELSE 0 END
         END AS stage_rank
       FROM job_keys k
       JOIN jobs j ON j.id = k.job_id
       WHERE ((k.key >= 'url:' AND k.key < 'url;') OR (k.key >= 'alias:' AND k.key < 'alias;'))
         AND reconcile_norm_job_key(k.key) IS NOT NULL
       ORDER BY stage_rank DESC, k.job_id ASC`,
    )
    .all() as {
    old_key: string;
    norm_key: string;
    job_id: number;
    stage_rank: number;
  }[];
  if (rows.length === 0) return;
  const insert = db.prepare(
    "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
  );
  const del = db.prepare("DELETE FROM job_keys WHERE key = ?");
  for (const row of rows) insert.run(row.norm_key, row.job_id);
  for (const row of rows) del.run(row.old_key);
}

/** Clears apply links that lead to no posting, and saves every address in one form. */
export function reconcileJobAddresses(db: DatabaseSync): void {
  db.function(
    "is_reconcile_non_posting_url",
    { deterministic: true },
    isReconcileNonPostingUrl,
  );
  db.exec(RECONCILE_JUNK_APPLY_URLS_SQL);
  if (tableHasRows(db, "job_keys")) {
    db.function(
      "reconcile_norm_job_key",
      { deterministic: true },
      reconcileNormJobKey,
    );
    reconcileMixedCaseJobKeys(db);
  }
}
