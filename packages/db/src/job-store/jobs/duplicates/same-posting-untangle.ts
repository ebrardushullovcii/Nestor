import { observedApplicationTargetsForJob } from "../../postings/observed-apply-urls";
import { listingPath, postingNumber } from "../../postings/posting-numbers";
import { requisitionKeyPrefix } from "../../postings/requisition-ids";
import { sentPages, sentThrough } from "../../sends/ledger/sent-postings";
import type { Statements } from "../../shared/statements";
import { normalizeUrl, boardOf } from "../../postings/urls";
import {
  employerApplyTarget,
  recordApplyTarget,
} from "../../postings/apply-targets";
import { employerRequisitionId } from "./same-posting-numbers";

/**
 * One listing on a board, across its hosts, its tracking parameters and the
 * sections it is filed under: We Work Remotely serves one posting at
 * /listings/<name> and /remote-jobs/<name>.
 */
function listingOf(url: string): string {
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.split("/").filter(Boolean).at(-1) ?? "";
    return `${boardOf(url)}/${name.toLowerCase()}`;
  } catch {
    return url.toLowerCase();
  }
}

/**
 * Lets a job go of listings that were joined to it by mistake. A board's own
 * page that many listings carry as their apply link (a help article, an
 * account sign-up) and a board number that repeats across employers once
 * joined every such listing into one job, and the next full read of any of
 * them rewrote that job's facts. A job is tangled when its own board holds
 * another listing, or another board holds several, that neither its own
 * listing (its first URL, which is never rewritten) nor its employer's
 * application form ties to it. A tangled job keeps only those tied listings.
 * The rest are let go with their keys and remembered cards, and its own
 * card is forgotten too, so the next search reads each listing again and
 * saves or joins it by the current rules; reading its own page restores the
 * job's facts. Jobs whose listings are one per board are left alone.
 */
export function* untangleSteps(
  sql: Statements,
): Generator<undefined, { id: number; released: number }[]> {
  const report: { id: number; released: number }[] = [];
  const jobs = sql(
    `SELECT j.id, j.company, j.url, j.apply_url FROM jobs j
     WHERE (SELECT count(*) FROM job_sightings s WHERE s.job_id = j.id) > 1`,
  ).all() as {
    id: number;
    company: string;
    url: string;
    apply_url: string | null;
  }[];
  for (const job of jobs) {
    yield;
    const sightings = sql(
      "SELECT url, apply_url FROM job_sightings WHERE job_id = ?",
    ).all(job.id) as { url: string; apply_url: string | null }[];
    const own = listingOf(job.url);
    const targets = new Set<string>();
    // Its facts and apply link may have been rewritten; its own listing's
    // sightings keep the link that listing gave.
    for (const row of sightings.filter((s) => listingOf(s.url) === own)) {
      const target = employerApplyTarget(row.url, row.apply_url);
      if (target) targets.add(target);
    }
    // The posting its application was sent through ties a listing too, when
    // the listing that was applied to stored no link to it.
    const sent = sentPages(sql, job.id);
    const observed = observedApplicationTargetsForJob(
      sql,
      job.id,
      job.url,
      job.company,
    );
    // Proven redirect/card URL aliases of this job stay tied across restarts.
    const aliases = new Set(
      (
        sql(
          "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'alias:' AND key < 'alias;'",
        ).all(job.id) as { key: string }[]
      ).map((row) => row.key.slice("alias:".length)),
    );
    // A board keeps the posting number it reported as this job's ID when the
    // employer retitles the posting, so its other addresses carry it too.
    const ownPath = listingPath(normalizeUrl(job.url));
    const numbers = ownPath
      ? (
          sql(
            "SELECT key FROM job_keys WHERE job_id = ? AND key >= 'id:' AND key < 'id;'",
          ).all(job.id) as { key: string }[]
        )
          .map(({ key }) => key.slice(key.indexOf(":", 3) + 1))
          .filter((id) => postingNumber(id) === id && ownPath.tokens.has(id))
      : [];
    const carriesNumber = (url: string) => {
      const path = numbers.length ? listingPath(normalizeUrl(url)) : null;
      return (
        path !== null &&
        path.parent === ownPath?.parent &&
        numbers.some((number) => path.tokens.has(number))
      );
    };
    // Only the employer's own numbers tie a listing: another board can
    // number a different employer's posting the same way.
    const reqOf = (url: string | null, trusted: boolean) =>
      employerRequisitionId(url, job.company, trusted);
    const formReqOf = (row: { url: string; apply_url: string | null }) =>
      reqOf(
        row.apply_url,
        employerApplyTarget(row.url, row.apply_url) !== null,
      );
    const ownReqIds = new Set<string>();
    const ownUrlReq = reqOf(job.url, false);
    if (ownUrlReq) ownReqIds.add(ownUrlReq);
    for (const row of sightings.filter((s) => listingOf(s.url) === own)) {
      const req = formReqOf(row);
      if (req) ownReqIds.add(req);
    }
    const carriesOwnReqId = (row: {
      url: string;
      apply_url: string | null;
    }) => {
      if (!ownReqIds.size) return false;
      const u = reqOf(row.url, false);
      if (u && ownReqIds.has(u)) return true;
      const a = formReqOf(row);
      return Boolean(a && ownReqIds.has(a));
    };
    const tied = (row: { url: string; apply_url: string | null }) => {
      if (listingOf(row.url) === own) return true;
      if (aliases.has(normalizeUrl(row.url))) return true;
      if (carriesNumber(row.url)) return true;
      if (carriesOwnReqId(row)) return true;
      const target = employerApplyTarget(row.url, row.apply_url);
      if (
        target !== null &&
        (targets.has(target) ||
          sentThrough(sent, target) ||
          observed.includes(target))
      ) {
        return true;
      }
      return observed.includes(normalizeUrl(row.url));
    };
    const listings = new Map<string, Set<string>>();
    for (const row of sightings) {
      const board = boardOf(row.url);
      const seen = listings.get(board) ?? new Set<string>();
      seen.add(listingOf(row.url));
      listings.set(board, seen);
    }
    const loose = sightings.filter((row) => !tied(row));
    const tangled = loose.some((row) => {
      const board = boardOf(row.url);
      return board === boardOf(job.url) || listings.get(board)!.size > 1;
    });
    if (!tangled) continue;
    const kept = sightings.filter(tied);
    for (const row of loose)
      sql("DELETE FROM job_sightings WHERE job_id = ? AND url = ?").run(
        job.id,
        row.url,
      );
    // Its keys came partly from listings that were never this job's, and
    // partly from shared board pages no key is made from any more. It keeps
    // the keys of its own listings and employer forms; its own page gives
    // back the rest when it is read again.
    sql(
      `DELETE FROM job_keys WHERE job_id = ? AND (key >= 'id:' AND key < 'id;'
         OR key >= 'apply:' AND key < 'apply;'
         OR key >= 'req:' AND key < 'req;'
         OR key >= 'url:' AND key < 'url;' OR key >= 'facts:' AND key < 'facts;'
         OR key >= 'role:' AND key < 'role;')`,
    ).run(job.id);
    const addKey = sql(
      "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
    );
    addKey.run(`url:${normalizeUrl(job.url)}`, job.id);
    for (const reqId of ownReqIds)
      addKey.run(`${requisitionKeyPrefix(reqId)}${job.id}`, job.id);
    for (const row of kept) {
      addKey.run(`url:${normalizeUrl(row.url)}`, job.id);
      const target = employerApplyTarget(row.url, row.apply_url);
      if (target) recordApplyTarget(sql, target, job.id);
    }
    for (const obs of observed) recordApplyTarget(sql, obs, job.id);
    sql("DELETE FROM listing_card_evidence WHERE job_id = ?").run(job.id);
    if (!kept.some((row) => row.apply_url === job.apply_url))
      sql("UPDATE jobs SET apply_url = ? WHERE id = ?").run(
        kept.find((row) => listingOf(row.url) === own)?.apply_url ?? null,
        job.id,
      );
    sql(
      "UPDATE jobs SET source_count = (SELECT count(DISTINCT site) FROM job_sightings WHERE job_id = ?) WHERE id = ?",
    ).run(job.id, job.id);
    report.push({ id: job.id, released: loose.length });
  }
  return report;
}
