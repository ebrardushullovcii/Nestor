import { listingPath } from "../../postings/posting-numbers";
import {
  extractUrlRequisitionId,
  namesEmployerRequisition,
  normalizeRequisitionId,
  requisitionIdsConflict,
  unreadSlugNumbers,
} from "../../postings/requisition-ids";
import { sentElsewhere, sentThrough } from "../../sends/ledger/sent-postings";
import type { Statements } from "../../shared/statements";
import {
  normalizeUrl,
  siteOf,
  tenantSiteOf,
  boardOf,
  hasUniquePostingTarget,
} from "../../postings/urls";
import {
  locationsCompatibleForPortalCollapse,
  distinctSpecificPlaces,
} from "../../postings/locations";
import { roleRangeEnd } from "../../postings/employer-names";
import {
  employerApplyTarget,
  isBoardRedirect,
  boardListingsOf,
  isEmployerOrAtsListingUrl,
  targetsConflict,
} from "../../postings/apply-targets";
import {
  sourceIdsConflict,
  type PostingFacts,
  syncPostingFactsCache,
  loadCachedPostingFacts,
  postingFactsForMatch,
} from "./posting-facts";
import { isNonPostingApplyUrl } from "../../postings/non-posting-urls";

function hasSetIntersection(
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined,
): boolean {
  if (!left?.size || !right?.size) return false;
  for (const value of left) {
    if (right.has(value)) return true;
  }
  return false;
}

// A target on the other side can identify an ATS tenant even when its
// name differs from the employer or one URL carries a locale prefix. Compare
// the complete normalized posting, never just the tenant or host.
function postingUrls(own: PostingFacts, other: PostingFacts): Set<string> {
  const urls = new Set([...own.targets, ...own.employerListings]);
  for (const target of other.targets) {
    const targetSite = siteOf(`https://${target}`);
    const targetTenant = tenantSiteOf(`https://${target}`);
    for (const listing of own.listings) {
      const listingSite = siteOf(`https://${listing}`);
      if (
        targetSite === listingSite ||
        targetTenant === tenantSiteOf(`https://${listing}`)
      ) {
        urls.add(listing);
      }
    }
  }
  return urls;
}

function distinctSameTenantUniqueListings(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  const rightByTenant = new Map<string, Set<string>>();
  for (const url of right) {
    if (!hasUniquePostingTarget(url)) continue;
    const tenant = tenantSiteOf(`https://${url}`);
    let set = rightByTenant.get(tenant);
    if (!set) {
      set = new Set();
      rightByTenant.set(tenant, set);
    }
    set.add(url);
  }
  if (!rightByTenant.size) return false;
  for (const url of left) {
    if (!hasUniquePostingTarget(url)) continue;
    const tenant = tenantSiteOf(`https://${url}`);
    const otherUrls = rightByTenant.get(tenant);
    if (!otherUrls) continue;
    if (!otherUrls.has(url)) return true;
  }
  return false;
}

/**
 * Different employer forms are different postings, and so are different
 * posting pages on one board. An employer's careers page and its ATS posting
 * are pages on two boards that can present one posting: they do not prove a
 * difference, and the other facts decide.
 */
function employerPagesConflict(
  left: PostingFacts,
  right: PostingFacts,
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): boolean {
  if (!targetsConflict(a, b)) return false;
  if (targetsConflict(left.targets, right.targets)) return true;
  const boards = new Set([...a].map((page) => boardOf(`https://${page}`)));
  return [...b].some((page) => boards.has(boardOf(`https://${page}`)));
}

// Neither matching place nor a unique role can override different postings.
export function compatiblePostings(
  left: PostingFacts,
  right: PostingFacts,
): boolean {
  if (sourceIdsConflict(left.sourceIds, right.sourceIds)) return false;
  if (requisitionIdsConflict(left, right)) return false;
  if (distinctSameTenantUniqueListings(left.listings, right.listings))
    return false;
  const a = postingUrls(left, right);
  const b = postingUrls(right, left);
  if (
    employerPagesConflict(left, right, a, b) ||
    sentElsewhere(left.sent, b) ||
    sentElsewhere(right.sent, a)
  )
    return false;
  // A rejected match on a shared intake URL must not be re-merged by
  // employer/title fallback. Preserve the same location distinction as
  // sameApplyPosting unless there is an actual shared posting identifier.
  if (
    hasSetIntersection(left.targets, right.targets) &&
    distinctSpecificPlaces(left.location, right.location) &&
    ![...left.targets].some(
      (target) => right.targets.has(target) && hasUniquePostingTarget(target),
    )
  )
    return false;
  if (
    !left.targets.size &&
    !right.targets.size &&
    hasSetIntersection(left.portals, right.portals)
  ) {
    return (
      hasSetIntersection(left.portalPostingKeys, right.portalPostingKeys) &&
      locationsCompatibleForPortalCollapse(left.location, right.location)
    );
  }
  return true;
}

// A mirror can point at another saved listing without making their owners
// duplicates. Compare the owners before a URL, card, or form joins them.
export function savedRequisitionsConflict(
  sql: Statements,
  left: number,
  right: number,
): boolean {
  return requisitionConflicts(sql)(left, right);
}

/**
 * The same for many pairs in a row. The saved facts are checked for changes
 * once, here, so nothing may be written while the answer is in use.
 */
export function requisitionConflicts(
  sql: Statements,
): (left: number, right: number) => boolean {
  const cache = syncPostingFactsCache(sql);
  return (left, right) => {
    const a = loadCachedPostingFacts(sql, left, cache).facts;
    const b = loadCachedPostingFacts(sql, right, cache).facts;
    return (
      sourceIdsConflict(a.sourceIds, b.sourceIds) ||
      requisitionIdsConflict(a, b)
    );
  };
}

// A board redirect alone cannot tie two different specific places to one
// employer posting. Keep broad or missing location labels inconclusive.
function conflictingPlaces(left: PostingFacts, right: PostingFacts): boolean {
  if (
    !left.employerListings.size ||
    right.targets.size ||
    right.employerListings.size
  )
    return false;
  for (const listing of left.employerListings)
    if (sentThrough(right.sent, listing)) return false;
  return distinctSpecificPlaces(left.location, right.location);
}

/** Only a unique compatible role on another board can be a mirror. */
export function samePostingCandidates(
  sql: Statements,
  prefix: string,
  own: PostingFacts,
  except?: number,
): number[] {
  const ids = sql(
    "SELECT DISTINCT job_id FROM job_keys WHERE key >= ? AND key < ? ORDER BY job_id",
  ).all(prefix, roleRangeEnd(prefix)) as { job_id: number }[];
  const candidates = new Map<number, PostingFacts>();
  for (const { job_id: id } of ids) {
    if (id === except) continue;
    const saved = postingFactsForMatch(sql, id);
    if (hasSetIntersection(own.boards, saved.boards)) continue;
    if (compatiblePostings(own, saved)) candidates.set(id, saved);
  }
  if (candidates.size > 1 && own.portalPostingKeys.size) {
    const linked = [...candidates.keys()].filter((id) =>
      hasSetIntersection(
        own.portalPostingKeys,
        candidates.get(id)!.portalPostingKeys,
      ),
    );
    if (linked.length) return linked;
  }
  // Location alone must not select one of several same-title openings.
  for (const saved of candidates.values()) {
    if (conflictingPlaces(own, saved) || conflictingPlaces(saved, own))
      return [];
  }
  return [...candidates.keys()];
}

/**
 * True when a saved board listing on the application link's site carries
 * the number the link names: the link is that board's redirect to the
 * posting, so the number is the board's (`board.example/l/1137410` for
 * `board.example/remote-jobs/frontend-engineer-acme-1137410`).
 */
export function savedBoardCarriesNumber(
  sql: Statements,
  applyUrl: string,
  number: string,
  company: string,
): boolean {
  const form = normalizeUrl(applyUrl);
  const host = form.split("/", 1)[0];
  if (!host || !form.includes("/")) return false;
  const rows = sql(
    `SELECT key FROM job_keys
     WHERE key >= ? AND key < ? AND instr(lower(key), ?) > 0`,
  ).all(`url:${host}/`, `url:${host}0`, number) as { key: string }[];
  return rows.some(({ key }) => {
    const listing = key.slice("url:".length);
    return (
      listing !== form &&
      listingPath(listing)?.tokens.has(number) === true &&
      !isEmployerOrAtsListingUrl(`https://${listing}`, company)
    );
  });
}

/**
 * Removes the job's requisition keys that an earlier reading of its
 * addresses made and the current reading does not: a date or the digits of
 * a code at the end of a title slug (`deadline-301126`, `_R-060671`), or a
 * board's own number in its listing or redirect (`/l/1137410`). A key stays
 * when any of the job's addresses, forms, or the source's and employer's own
 * facts still give it, and when no address of the job shows the number at
 * all, since a source reported it. Returns the IDs dropped.
 */
export function dropMisreadRequisitionKeys(
  sql: Statements,
  jobId: number,
): string[] {
  const reqKeys = sql(
    "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'req:' AND key < 'req;'",
  ).all(jobId) as { key: string }[];
  if (!reqKeys.length) return [];
  const job = sql("SELECT company, url, apply_url FROM jobs WHERE id = ?").get(
    jobId,
  ) as { company: string; url: string; apply_url: string | null } | undefined;
  if (!job) return [];
  const sightings = sql(
    "SELECT url, apply_url, source_id FROM job_sightings WHERE job_id = ?",
  ).all(jobId) as {
    url: string;
    apply_url: string | null;
    source_id: string;
  }[];
  const stored = sql(
    `SELECT json_extract(facts_json, '$.atsProvider') AS ats,
            json_extract(facts_json, '$.employerPosting.pageUrl') AS page_url,
            json_extract(facts_json, '$.employerPosting.sourceJobId') AS page_id
     FROM job_details WHERE job_id = ? AND json_valid(facts_json)`,
  ).get(jobId) as
    | { ats: unknown; page_url: unknown; page_id: unknown }
    | undefined;
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value : null;
  const hasAtsFact = text(stored?.ats) !== null;
  // As on save: a listing an ATS feed reported is the employer's own page.
  const employerPage = (url: string) =>
    hasAtsFact || isEmployerOrAtsListingUrl(url, job.company);
  const savedUrls = (
    sql(
      `SELECT key FROM job_keys WHERE job_id = ?
       AND ((key >= 'url:' AND key < 'url;') OR (key >= 'alias:' AND key < 'alias;'))`,
    ).all(jobId) as { key: string }[]
  ).map(({ key }) => `https://${key.slice(key.indexOf(":") + 1)}`);
  const rows = [job, ...sightings];
  const boards = boardListingsOf(
    job.company,
    rows.map((row) => row.url),
  );
  const { given, misread } = readRequisitionEvidence({
    rows,
    savedUrls,
    employerPage,
    boards,
    job,
    text,
    stored,
    sightings,
    sql,
    jobId,
  });
  const dropped: string[] = [];
  const remove = sql("DELETE FROM job_keys WHERE key = ?");
  for (const { key } of reqKeys) {
    const sep = key.indexOf("|", 4);
    const id = sep > 4 ? key.slice(4, sep) : "";
    if (!id || !misread.has(id) || given.has(id)) continue;
    remove.run(key);
    dropped.push(id);
  }
  return dropped;
}

function readRequisitionEvidence(input: {
  rows: (
    | { company: string; url: string; apply_url: string | null }
    | { url: string; apply_url: string | null; source_id: string }
  )[];
  savedUrls: string[];
  employerPage: (url: string) => boolean;
  boards: string[];
  job: { company: string; url: string; apply_url: string | null };
  text: (value: unknown) => string | null;
  stored: { ats: unknown; page_url: unknown; page_id: unknown } | undefined;
  sightings: { url: string; apply_url: string | null; source_id: string }[];
  sql: Statements;
  jobId: number;
}) {
  const {
    rows,
    savedUrls,
    employerPage,
    boards,
    job,
    text,
    stored,
    sightings,
    sql,
    jobId,
  } = input;
  const given = new Set<string>();
  const misread = new Set<string>();
  const read = (url: string, trusted: boolean) => {
    if (isNonPostingApplyUrl(url)) return;
    const extracted = extractUrlRequisitionId(url);
    if (extracted)
      (namesEmployerRequisition(extracted, trusted) ? given : misread).add(
        extracted.id,
      );
    for (const number of unreadSlugNumbers(url)) misread.add(number);
  };
  for (const url of [...rows.map((row) => row.url), ...savedUrls])
    read(url, employerPage(url));
  for (const row of rows) {
    if (!row.apply_url || isNonPostingApplyUrl(row.apply_url)) continue;
    const target = employerApplyTarget(row.url, row.apply_url);
    const redirect = target !== null && isBoardRedirect(row.apply_url, boards);
    read(
      row.apply_url,
      (target !== null && !redirect) ||
        isEmployerOrAtsListingUrl(row.apply_url, job.company),
    );
  }
  const pageUrl = text(stored?.page_url);
  if (pageUrl) read(pageUrl, true);
  const pageId = normalizeRequisitionId(text(stored?.page_id));
  if (pageId) given.add(pageId);
  // A source's own ID names the employer's requisition on its own pages.
  const employerSources = new Set(
    sightings.filter((s) => employerPage(s.url)).map((s) => s.source_id),
  );
  for (const { key } of sql(
    "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'id:' AND key < 'id;'",
  ).all(jobId) as { key: string }[]) {
    const sep = key.indexOf(":", 3);
    if (sep <= 3 || !employerSources.has(key.slice(3, sep))) continue;
    const id = normalizeRequisitionId(key.slice(sep + 1));
    if (id) given.add(id);
  }

  return { given, misread };
}
