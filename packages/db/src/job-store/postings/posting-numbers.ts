import type { Statements } from "../shared/statements";
import { normalizeUrl } from "./urls";
import { sameEmployer } from "./employer-names";

/**
 * A board's own posting number carried in its listing addresses. Boards such
 * as Wellfound (`/jobs/4420223-<title>`) and Remotive (`/<title>-2091135`)
 * keep the number when the employer retitles the posting, so one posting can
 * be saved under several addresses that differ only in their title words.
 *
 * A number counts only after a source reported it as a posting's ID (an `id:`
 * job key, or the incoming listing's `sourceJobId`) and that listing's own
 * address carries it. Words in an address alone (a deadline such as
 * `deadline-301126`, a year) never tie postings together.
 */

/** At least five letters or digits, one of them a digit. */
const POSTING_NUMBER = /^(?=[a-z]*\d)[a-z0-9]{5,}$/u;

export function postingNumber(value: string | null | undefined): string | null {
  const id = value?.trim().toLowerCase();
  return id && POSTING_NUMBER.test(id) ? id : null;
}

interface ListingPath {
  /** Host and every path segment before the listing's own. */
  parent: string;
  /** The words and numbers of the listing's own (last) path segment. */
  tokens: Set<string>;
}

/** The board path and last-segment tokens of a normalized listing address. */
export function listingPath(normalized: string): ListingPath | null {
  const path = normalized.split(/[?#]/u, 1)[0] ?? "";
  const slash = path.lastIndexOf("/");
  if (slash <= 0) return null;
  const parent = path.slice(0, slash).toLowerCase();
  // A posting sits under at least one route segment, never at a host root.
  if (!parent.includes("/")) return null;
  const tokens = new Set(
    path
      .slice(slash + 1)
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(Boolean),
  );
  return tokens.size ? { parent, tokens } : null;
}

function carries(key: string, parent: string, number: string): boolean {
  const path = listingPath(key.slice("url:".length));
  return path !== null && path.parent === parent && path.tokens.has(number);
}

/** The reported number when the path has it; without one, all that could be. */
function numbersInPath(
  tokens: ReadonlySet<string>,
  sourceJobId: string | null | undefined,
): string[] {
  const reported = postingNumber(sourceJobId);
  if (reported) return tokens.has(reported) ? [reported] : [];
  if (sourceJobId?.trim()) return [];
  return [...tokens].filter((token) => postingNumber(token));
}

interface PostingNumberLink {
  jobId: number;
  postingNumber: string;
}

/**
 * Other saved jobs whose listing on the same board path carries this
 * listing's posting number. Same employer only, and never a job whose own
 * source ID on this source names a different posting.
 */
export function postingNumberLinks(
  sql: Statements,
  listing: {
    url: string;
    company: string;
    sourceId: string;
    sourceJobId?: string | null;
  },
  except?: number,
): PostingNumberLink[] {
  const path = listingPath(normalizeUrl(listing.url));
  if (!path) return [];
  const reported = postingNumber(listing.sourceJobId);
  const candidates = numbersInPath(path.tokens, listing.sourceJobId);
  if (!candidates.length) return [];
  const idKey = (number: string) => `id:${listing.sourceId}:${number}`;
  const findKey = sql("SELECT job_id FROM job_keys WHERE key = ?");
  const ownUrls = sql(
    "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'url:' AND key < 'url;'",
  );
  // A listing that did not report its number: one of its tokens may be a
  // number another saved listing of this board reported and carries too.
  const numbers = reported
    ? candidates
    : candidates.filter((token) => {
        const owner = findKey.get(idKey(token)) as
          | { job_id: number }
          | undefined;
        return (
          owner !== undefined &&
          (ownUrls.all(owner.job_id) as { key: string }[]).some(({ key }) =>
            carries(key, path.parent, token),
          )
        );
      });
  if (!numbers.length) return [];

  const company = sql("SELECT company FROM jobs WHERE id = ?");
  const sourceIds = sql(
    "SELECT key FROM job_keys WHERE job_id = ? AND key >= ? AND key < ?",
  );
  const prefix = `id:${listing.sourceId}:`;
  const idsForJob = (id: number) =>
    (
      sourceIds.all(id, prefix, `id:${listing.sourceId};`) as {
        key: string;
      }[]
    ).map(({ key }) => key.slice(prefix.length));
  // A detail read starts with an address, without the listing's source ID.
  // Respect the saved ID on both sides, regardless of which job was opened.
  const ownIds = except === undefined ? [] : idsForJob(except);
  const scan = sql(
    `SELECT key, job_id FROM job_keys
     WHERE key >= ? AND key < ? AND instr(lower(key), ?) > 0`,
  );
  const links = new Map<number, string>();
  for (const number of numbers) {
    if (ownIds.length && !ownIds.includes(number)) continue;
    const candidates = new Set<number>();
    const owner = findKey.get(idKey(number)) as { job_id: number } | undefined;
    if (owner) candidates.add(owner.job_id);
    for (const row of scan.all(
      `url:${path.parent}/`,
      `url:${path.parent}0`,
      number,
    ) as { key: string; job_id: number }[])
      if (carries(row.key, path.parent, number)) candidates.add(row.job_id);
    for (const id of candidates) {
      if (id === except || links.has(id)) continue;
      const saved = company.get(id) as { company: string } | undefined;
      if (!saved || !sameEmployer(saved.company, listing.company)) continue;
      const own = idsForJob(id);
      if (own.length && !own.includes(number)) continue;
      links.set(id, number);
    }
  }
  return [...links].map(([jobId, postingNumber]) => ({ jobId, postingNumber }));
}

/**
 * Every group of saved jobs tied by a reported posting number, for the
 * startup join: the job holding the `id:` key, and the other jobs whose
 * listing on that board path carries the number.
 */
export function postingNumberGroups(
  sql: Statements,
): { owner: number; postingNumber: string; others: number[] }[] {
  const byPath = new Map<string, Set<number>>();
  const urlsByJob = new Map<number, string[]>();
  for (const row of sql(
    "SELECT key, job_id FROM job_keys WHERE key >= 'url:' AND key < 'url;'",
  ).all() as { key: string; job_id: number }[]) {
    const path = listingPath(row.key.slice("url:".length));
    if (!path) continue;
    const urls = urlsByJob.get(row.job_id) ?? [];
    urls.push(row.key);
    urlsByJob.set(row.job_id, urls);
    for (const token of path.tokens) {
      if (!postingNumber(token)) continue;
      const at = `${path.parent}\0${token}`;
      const jobs = byPath.get(at) ?? new Set<number>();
      jobs.add(row.job_id);
      byPath.set(at, jobs);
    }
  }
  const sourceIds = new Map<number, Map<string, Set<string>>>();
  const idRows = sql(
    "SELECT key, job_id FROM job_keys WHERE key >= 'id:' AND key < 'id;' ORDER BY key",
  ).all() as { key: string; job_id: number }[];
  const parsed = idRows.flatMap((row) => {
    const sep = row.key.indexOf(":", 3);
    if (sep <= 3) return [];
    const sourceId = row.key.slice(3, sep);
    const id = row.key.slice(sep + 1);
    const ids = sourceIds.get(row.job_id) ?? new Map<string, Set<string>>();
    const values = ids.get(sourceId) ?? new Set<string>();
    values.add(id);
    ids.set(sourceId, values);
    sourceIds.set(row.job_id, ids);
    const number = postingNumber(id);
    return number === id ? [{ owner: row.job_id, sourceId, number }] : [];
  });
  const company = sql("SELECT company FROM jobs WHERE id = ?");
  const groups: { owner: number; postingNumber: string; others: number[] }[] =
    [];
  for (const { owner, sourceId, number } of parsed) {
    const others = new Set<number>();
    for (const key of urlsByJob.get(owner) ?? []) {
      const path = listingPath(key.slice("url:".length));
      if (!path?.tokens.has(number)) continue;
      for (const id of byPath.get(`${path.parent}\0${number}`) ?? [])
        if (id !== owner) others.add(id);
    }
    if (!others.size) continue;
    const ownerCompany = (company.get(owner) as { company: string } | undefined)
      ?.company;
    if (ownerCompany === undefined) continue;
    const kept = [...others].filter((id) => {
      const saved = company.get(id) as { company: string } | undefined;
      if (!saved || !sameEmployer(saved.company, ownerCompany)) return false;
      const own = sourceIds.get(id)?.get(sourceId);
      return !own?.size || own.has(number);
    });
    if (kept.length)
      groups.push({
        owner,
        postingNumber: number,
        others: kept.sort((a, b) => a - b),
      });
  }
  return groups;
}
