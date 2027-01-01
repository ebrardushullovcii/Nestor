import {
  extractUrlRequisitionId,
  namesEmployerRequisition,
} from "../../postings/requisition-ids";
import type { Statements } from "../../shared/statements";
import {
  stripTrackingInPlace,
  formatNormalizedUrl,
  isSpecificCleanedUrl,
} from "../../postings/urls";
import {
  employerApplyTarget,
  isBoardRedirect,
  boardListingsOf,
  offBoardApplyPortal,
  offBoardPortalPostingKey,
  type CompanyUrlTokens,
  companyUrlTokens,
  matchesCompanyUrlParsed,
} from "../../postings/apply-targets";
import { sentJobIdsForUrl, sentPages } from "../../sends/ledger/sent-postings";
import {
  isNonPostingApplyParsed,
  isNonPostingApplyUrl,
} from "../../postings/non-posting-urls";
import { hasPostingIdentifierSegment } from "../../postings/unique-posting-target";

/**
 * Two postings carrying distinct non-empty source requisition IDs (`id:` keys)
 * on the same source/board are distinct requisitions and must never collapse.
 */
export function sourceIdsConflict(
  left: ReadonlyMap<string, ReadonlySet<string>>,
  right: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  for (const [sourceId, leftIds] of left) {
    const rightIds = right.get(sourceId);
    if (!leftIds.size || !rightIds?.size) continue;
    let overlaps = false;
    for (const reqId of leftIds) {
      if (rightIds.has(reqId)) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) return true;
  }
  return false;
}

export interface PostingFacts {
  location: string;
  boards: Set<string>;
  listings: Set<string>;
  employerListings: Set<string>;
  targets: Set<string>;
  portals: Set<string>;
  portalPostingKeys: Set<string>;
  sourceIds: Map<string, Set<string>>;
  requisitionIds: Set<string>;
  listingRequisitionIds: Set<string>;
  formRequisitionIds: Set<string>;
  sent: Set<string>;
}

export interface CachedPostingFacts {
  facts: PostingFacts;
  companyTokens: CompanyUrlTokens | null;
  jobUrl: string;
  sites: Set<string>;
}

function trackPostingFactsChanges(
  table: string,
  options: {
    updateColumns: string;
    when?: { insert?: string; update?: string; delete?: string };
  },
): string {
  const trigger = (
    event: "INSERT" | "DELETE" | "UPDATE",
    action: string,
    condition?: string,
  ) =>
    `CREATE TEMP TRIGGER IF NOT EXISTS posting_facts_${table}_${event}
      AFTER ${action} ON main.${table}${condition ? `\n      WHEN ${condition}` : ""}
      BEGIN UPDATE posting_facts_revision SET revision = total_changes() + 1, writes = writes + 1; END;`;
  return [
    trigger("INSERT", "INSERT", options.when?.insert),
    trigger("DELETE", "DELETE", options.when?.delete),
    trigger(
      "UPDATE",
      `UPDATE OF ${options.updateColumns}`,
      options.when?.update,
    ),
  ].join("\n");
}

/**
 * Tracks changes to saved posting identity inputs (`jobs`, `job_sightings`,
 * and `id:` `job_keys`) using a TEMP revision table so `savedPostingFacts`
 * can reuse cached per-job facts across merges while automatically invalidating
 * on direct SQL, rollbacks, resets, or other-connection writes.
 */
export const POSTING_FACTS_INDEX_SCHEMA = `
  CREATE TEMP TABLE IF NOT EXISTS posting_facts_revision(revision INTEGER NOT NULL, writes INTEGER NOT NULL);
  DELETE FROM temp.posting_facts_revision;
  INSERT INTO temp.posting_facts_revision VALUES (total_changes() + 1, 0);
  ${trackPostingFactsChanges("jobs", {
    updateColumns: "id, company, location, url, apply_url, rowid, _rowid_, oid",
    when: {
      update:
        "OLD.id IS NOT NEW.id OR OLD.company IS NOT NEW.company OR OLD.location IS NOT NEW.location OR OLD.url IS NOT NEW.url OR OLD.apply_url IS NOT NEW.apply_url",
    },
  })}
  ${trackPostingFactsChanges("job_sightings", {
    updateColumns: "job_id, url, site, apply_url",
    when: {
      update:
        "OLD.job_id IS NOT NEW.job_id OR OLD.url IS NOT NEW.url OR OLD.site IS NOT NEW.site OR OLD.apply_url IS NOT NEW.apply_url",
    },
  })}
  ${trackPostingFactsChanges("job_keys", {
    updateColumns: "key, job_id",
    when: {
      insert:
        "(NEW.key >= 'id:' AND NEW.key < 'id;') OR (NEW.key >= 'req:' AND NEW.key < 'req;')",
      delete:
        "(OLD.key >= 'id:' AND OLD.key < 'id;') OR (OLD.key >= 'req:' AND OLD.key < 'req;')",
      update:
        "(OLD.key >= 'id:' AND OLD.key < 'id;') OR (NEW.key >= 'id:' AND NEW.key < 'id;') OR (OLD.key >= 'req:' AND OLD.key < 'req;') OR (NEW.key >= 'req:' AND NEW.key < 'req;')",
    },
  })}
`;

// Count all retained rows, including sightings and source IDs of a single
// widely syndicated opening. An oversized result is still used for this read.
const MAX_CACHED_ROWS = 8192;

interface PostingRevision {
  version: string;
  writes: number;
}

interface PostingFactsCache {
  revision: PostingRevision;
  rows: number;
  entries: Map<number, CachedPostingFacts>;
}

const postingFactsCaches = new WeakMap<Statements, PostingFactsCache>();

export function postingFactsRevision(
  sql: Statements,
): PostingRevision | undefined {
  if (
    !postingFactsCaches.has(sql) &&
    !sql(
      "SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name='posting_facts_revision'",
    ).get()
  )
    return undefined;
  return sql(`SELECT revision || ':' || data_version AS version, writes
    FROM temp.posting_facts_revision, pragma_data_version`).get() as
    | PostingRevision
    | undefined;
}

export function syncPostingFactsCache(
  sql: Statements,
): PostingFactsCache | undefined {
  const revision = postingFactsRevision(sql);
  if (!revision) return undefined;
  const existing = postingFactsCaches.get(sql);
  if (existing?.revision.version === revision.version) return existing;
  const fresh = {
    revision,
    rows: 0,
    entries: new Map<number, CachedPostingFacts>(),
  };
  postingFactsCaches.set(sql, fresh);
  return fresh;
}

export function reserveRows(cache: PostingFactsCache, rows: number): boolean {
  if (cache.rows + rows > MAX_CACHED_ROWS) {
    cache.entries.clear();
    cache.rows = 0;
    return false;
  }
  cache.rows += rows;
  return true;
}

export function addPostingSourceId(
  sourceIds: Map<string, Set<string>>,
  key: string,
): void {
  const sep = key.indexOf(":", 3);
  if (sep <= 3 || sep === key.length - 1) return;
  const sourceId = key.slice(3, sep);
  const reqId = key.slice(sep + 1);
  let ids = sourceIds.get(sourceId);
  if (!ids) {
    ids = new Set<string>();
    sourceIds.set(sourceId, ids);
  }
  ids.add(reqId);
}

function addPostingRequisitionKey(
  requisitionIds: Set<string>,
  key: string,
): void {
  const sep = key.indexOf("|", 4);
  if (sep <= 4) return;
  const reqId = key.slice(4, sep);
  if (reqId) requisitionIds.add(reqId);
}

export function addPostingRow(
  facts: PostingFacts,
  tokens: CompanyUrlTokens | null,
  row: { url: string; apply_url: string | null },
  boardListings: readonly string[] = [],
): void {
  let parsed: URL | null = null;
  try {
    parsed = new URL(row.url.trim());
  } catch {
    parsed = null;
  }
  if (parsed) {
    const labels = parsed.hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .split(".");
    facts.boards.add((labels.length >= 3 ? labels.slice(1) : labels).join("."));
    const nonPosting = isNonPostingApplyParsed(parsed);
    stripTrackingInPlace(parsed);
    const listing = formatNormalizedUrl(parsed);
    facts.listings.add(listing);
    const isEmployerListing =
      tokens !== null &&
      !nonPosting &&
      isSpecificCleanedUrl(parsed) &&
      matchesCompanyUrlParsed(parsed, tokens);
    if (isEmployerListing) {
      facts.employerListings.add(listing);
    }
    if (!nonPosting) {
      const urlReq = extractUrlRequisitionId(row.url);
      if (urlReq && namesEmployerRequisition(urlReq, isEmployerListing)) {
        facts.requisitionIds.add(urlReq.id);
        facts.listingRequisitionIds.add(urlReq.id);
      }
    }
  } else {
    facts.boards.add(row.url.toLowerCase());
    facts.listings.add(row.url.trim().toLowerCase());
  }
  addPostingForm(row, facts, boardListings);
}

// Keep the listing separate from the off-board form. A board's own apply
// route is not an employer form, but a direct employer listing can itself
// be the posting another board points to.
export function postingFacts(
  job: {
    company: string;
    location: string;
    url: string;
    apply_url: string | null;
  },
  boardListings: readonly string[] = [],
): CachedPostingFacts {
  const { company, location } = job;
  const facts: PostingFacts = {
    location,
    boards: new Set<string>(),
    listings: new Set<string>(),
    employerListings: new Set<string>(),
    targets: new Set<string>(),
    portals: new Set<string>(),
    portalPostingKeys: new Set<string>(),
    sourceIds: new Map(),
    requisitionIds: new Set<string>(),
    listingRequisitionIds: new Set<string>(),
    formRequisitionIds: new Set<string>(),
    sent: new Set(),
  };
  const companyTokens = companyUrlTokens(company);
  addPostingRow(facts, companyTokens, job, boardListings);
  return { facts, companyTokens, jobUrl: job.url, sites: new Set() };
}

export function loadCachedPostingFacts(
  sql: Statements,
  id: number,
  cache = syncPostingFactsCache(sql),
): CachedPostingFacts {
  const hit = cache?.entries.get(id);
  if (hit) return hit;

  const job = sql(
    "SELECT company, location, url, apply_url FROM jobs WHERE id = ?",
  ).get(id) as {
    company: string;
    location: string;
    url: string;
    apply_url: string | null;
  };
  const sightings = sql(
    "SELECT url, site, apply_url FROM job_sightings WHERE job_id = ?",
  ).all(id) as { url: string; site: string; apply_url: string | null }[];
  // The saved job's listing and application link can come from two boards.
  const boards = boardListingsOf(job.company, [
    job.url,
    ...sightings.map((sighting) => sighting.url),
  ]);
  const entry = postingFacts(job, boards);
  for (const sighting of sightings) {
    entry.sites.add(sighting.site);
    addPostingRow(entry.facts, entry.companyTokens, sighting, boards);
  }
  const keys = sql(
    `SELECT key FROM job_keys
     WHERE job_id = ?
       AND ((key >= 'id:' AND key < 'id;') OR (key >= 'req:' AND key < 'req;'))`,
  ).all(id) as { key: string }[];
  for (const row of keys) {
    if (row.key.startsWith("req:"))
      addPostingRequisitionKey(entry.facts.requisitionIds, row.key);
    else addPostingSourceId(entry.facts.sourceIds, row.key);
  }
  if (cache && reserveRows(cache, 1 + sightings.length + keys.length))
    cache.entries.set(id, entry);
  return entry;
}

// Reconciliation callers get a snapshot. The hot matching path only reads
// these sets and can share them without copying every prior sighting.
export function savedPostingFacts(sql: Statements, id: number): PostingFacts {
  return structuredClone(postingFactsForMatch(sql, id));
}

export function postingFactsForMatch(
  sql: Statements,
  id: number,
): PostingFacts {
  const { facts: base, jobUrl } = loadCachedPostingFacts(sql, id);
  const sent = sentPages(sql, id);
  let targets = base.targets;
  if (sent.size > 0) {
    targets = new Set(base.targets);
    // A board redirect can leave the final send as the only record of the
    // employer requisition. Don't treat intermediate pages as destinations.
    for (const page of sent) {
      const url = `https://${page}`;
      const leaf = URL.parse(url)?.pathname.split("/").at(-1);
      if (
        leaf &&
        hasPostingIdentifierSegment(leaf) &&
        employerApplyTarget(jobUrl, url) &&
        sentJobIdsForUrl(sql, page)?.has(id)
      )
        targets.add(page);
    }
  }
  return { ...base, targets, sent };
}

function addPostingForm(
  row: { url: string; apply_url: string | null },
  facts: PostingFacts,
  boardListings: readonly string[],
) {
  if (row.apply_url) {
    const target = employerApplyTarget(row.url, row.apply_url);
    const applyReq = isNonPostingApplyUrl(row.apply_url)
      ? null
      : extractUrlRequisitionId(row.apply_url);
    if (applyReq) facts.formRequisitionIds.add(applyReq.id);
    if (target) {
      facts.targets.add(target);
      if (
        applyReq &&
        (applyReq.explicitAtsParam ||
          !isBoardRedirect(row.apply_url, boardListings))
      )
        facts.requisitionIds.add(applyReq.id);
    }
    const portal = offBoardApplyPortal(row.url, row.apply_url);
    if (portal) facts.portals.add(portal);
    const portalPostingKey = offBoardPortalPostingKey(row.url, row.apply_url);
    if (portalPostingKey) facts.portalPostingKeys.add(portalPostingKey);
  }
}
