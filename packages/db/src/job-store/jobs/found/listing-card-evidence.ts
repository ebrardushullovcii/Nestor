import type { StatementSync } from "node:sqlite";
import type { FoundJob, ListingCard } from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import { sameEmployer } from "../../postings/employer-names";
import {
  type StoredListing,
  storedListing,
  storedListingWithLock,
  isLockedListingRow,
  type StoredListingWithLock,
} from "./listing-card-record";
import {
  CARD_FINGERPRINT_VERSION,
  hash,
  text,
  legacyV1CardFingerprint,
  legacyV2CardFingerprint,
  legacyBrowserCardMatchesStoredRow,
  cardFingerprint,
  legacyV3CardFingerprint,
  preSecondsV3CardFingerprint,
  preInlineAgeV3CardFingerprint,
} from "./listing-card-fingerprint";
import {
  unfollowedBoardLink,
  providerCardMatchesStoredRow,
  legacyNeedsRead,
} from "./listing-card-matching";

export const LISTING_CARD_EVIDENCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS listing_card_evidence (
  url TEXT NOT NULL,
  source_id TEXT NOT NULL,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  record_fingerprint TEXT NOT NULL,
  PRIMARY KEY (url, source_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS listing_card_evidence_by_job ON listing_card_evidence(job_id);
`;

/** Reuse verified, unchanged source evidence across searches and restarts.
 * Old trustworthy rows acquire a baseline without a page/model call. Suspect
 * legacy rows are repaired once; failed repairs remain due. */
export function prepareListingCards(
  sql: Statements,
  cards: readonly ListingCard[],
): {
  cards: ListingCard[];
  refreshUrls: string[];
} {
  const refreshUrls: string[] = [];
  const findJob = sql("SELECT job_id FROM job_keys WHERE key=?");
  const findEvidence = sql(
    "SELECT fingerprint,record_fingerprint FROM listing_card_evidence WHERE url=? AND source_id=?",
  );
  return {
    cards: cards.map((card) => {
      const fingerprint = cardFingerprint(card),
        url = normalizeUrl(card.url);
      const { match, matchedById } = matchListingCard(findJob, url, card);
      if (match) {
        const storedWithLock = storedListingWithLock(sql, match.job_id);
        if (!storedWithLock) {
          return { ...card, evidenceFingerprint: fingerprint };
        }
        if (
          matchedById &&
          card.companyHint &&
          !sameEmployer(storedWithLock.company, card.companyHint)
        ) {
          return { ...card, evidenceFingerprint: fingerprint };
        }
        if (isLockedListingRow(sql, storedWithLock)) {
          return { ...card, evidenceFingerprint: fingerprint };
        }
        // Date badges change with the passage of time. A new kind of
        // publication evidence can repair an undated job, but the age and
        // observation time must stay outside both durable fingerprints.
        const {
          listing_url: ownUrl,
          posted_at: published,
          card_age: cardAge,
          detail_age: detailAge,
        } = storedWithLock;
        const descriptionRow = sql(
          "SELECT description FROM job_details WHERE job_id=?",
        ).get(match.job_id) as { description: string } | undefined;
        // Preserve exact StoredListing property order so hash(row) matches storedListing().
        const row: StoredListing = {
          id: storedWithLock.id,
          title: storedWithLock.title,
          company: storedWithLock.company,
          location: storedWithLock.location,
          work_modes: storedWithLock.work_modes,
          salary_text: storedWithLock.salary_text,
          apply_url: storedWithLock.apply_url,
          description: descriptionRow?.description ?? "",
          seniority: storedWithLock.seniority,
          employment_type: storedWithLock.employment_type,
          salary_min: storedWithLock.salary_min,
          salary_max: storedWithLock.salary_max,
          salary_currency: storedWithLock.salary_currency,
          full_read: storedWithLock.full_read,
        };
        const recordFingerprint = hash(row);
        const { hasNewDate } = listingCardDateChanged({
          card,
          published,
          storedWithLock,
          ownUrl,
          url,
          cardAge,
          detailAge,
        });
        const directPrior = findEvidence.get(url, card.sourceId) as
          | { fingerprint: string; record_fingerprint: string }
          | undefined;
        const legacyWwwPrior =
          !directPrior && !url.startsWith("www.")
            ? (findEvidence.get(`www.${url}`, card.sourceId) as
                | { fingerprint: string; record_fingerprint: string }
                | undefined)
            : undefined;
        const prior = directPrior ?? legacyWwwPrior;
        const priorFromLegacyWww = Boolean(!directPrior && legacyWwwPrior);
        const { needsRefresh } = listingCardNeedsRefresh({
          storedWithLock,
          sql,
          card,
          row,
          prior,
          recordFingerprint,
          fingerprint,
        });
        if (needsRefresh || hasNewDate) refreshUrls.push(card.url);
        else if (
          !prior ||
          priorFromLegacyWww ||
          prior.fingerprint !== fingerprint ||
          prior.record_fingerprint !== recordFingerprint
        )
          writeCardEvidence(
            sql,
            url,
            card.sourceId,
            match.job_id,
            fingerprint,
            recordFingerprint,
          );
      }
      return { ...card, evidenceFingerprint: fingerprint };
    }),
    refreshUrls,
  };
}

/**
 * Re-syncs `listing_card_evidence.record_fingerprint` after a trusted internal
 * update (such as pre-writer live listing refresh or employer-page location
 * evidence) so unchanged source cards do not trigger a redundant re-read on
 * the next discovery cycle.
 */
export function syncListingCardRecordFingerprint(
  sql: Statements,
  jobId: number,
): void {
  const hasEvidence = sql(
    "SELECT 1 FROM listing_card_evidence WHERE job_id = ? LIMIT 1",
  ).get(jobId);
  if (!hasEvidence) return;
  const row = storedListing(sql, jobId);
  if (!row) return;
  sql(
    "UPDATE listing_card_evidence SET record_fingerprint = ? WHERE job_id = ?",
  ).run(hash(row), jobId);
}

/** Remember a terminal response for this sighting only. Preserve the last
 * live description and other sources' evidence so a changed card can reopen. */
export function rememberClosedCards(
  sql: Statements,
  urls: readonly string[],
  cards: readonly ListingCard[],
): void {
  const closed = new Set(urls);
  const find = sql(`SELECT j.id FROM job_keys k JOIN jobs j ON j.id=k.job_id
    WHERE k.key=? AND j.stage='hidden' AND j.hide_owner='closed_listing'`);
  for (const card of cards) {
    if (!closed.has(card.url)) continue;
    const url = normalizeUrl(card.url);
    const row = find.get(`url:${url}`) as { id: number } | undefined;
    if (!row) continue;
    writeCardEvidence(
      sql,
      url,
      card.sourceId,
      row.id,
      cardFingerprint(card),
      hash(storedListing(sql, row.id)),
    );
  }
}

function writeCardEvidence(
  sql: Statements,
  url: string,
  sourceId: string,
  id: number,
  fingerprint: string,
  recordFingerprint: string,
): void {
  sql(`INSERT INTO listing_card_evidence(url,source_id,job_id,fingerprint,record_fingerprint) VALUES(?,?,?,?,?)
    ON CONFLICT(url,source_id) DO UPDATE SET job_id=excluded.job_id,fingerprint=excluded.fingerprint,record_fingerprint=excluded.record_fingerprint`).run(
    url,
    sourceId,
    id,
    fingerprint,
    recordFingerprint,
  );
  if (!url.startsWith("www.")) {
    sql("DELETE FROM listing_card_evidence WHERE url=? AND source_id=?").run(
      `www.${url}`,
      sourceId,
    );
  }
}

/** Bind only the exact card whose full read succeeded. A new model decision,
 * not a lookup or failed attempt, supplies the replacement posting facts. */
export function rememberListingCardReads(
  sql: Statements,
  jobs: readonly FoundJob[],
  ids: readonly number[],
): void {
  for (const [index, job] of jobs.entries()) {
    const evidence = job.listingCardEvidence,
      id = ids[index];
    if (!evidence || id === undefined || job.facts?.fullListingRead !== true)
      continue;
    const recordFingerprint = hash(storedListing(sql, id));
    // Other source cards keep their own fingerprints. A legitimate merged read
    // updates the record binding without making every unchanged alias due again.
    sql(
      "UPDATE listing_card_evidence SET record_fingerprint=? WHERE job_id=?",
    ).run(recordFingerprint, id);
    writeCardEvidence(
      sql,
      normalizeUrl(evidence.url),
      evidence.sourceId,
      id,
      evidence.fingerprint,
      recordFingerprint,
    );
  }
}

function listingCardNeedsRefresh(input: {
  storedWithLock: StoredListingWithLock;
  sql: Statements;
  card: ListingCard;
  row: StoredListing;
  prior: { fingerprint: string; record_fingerprint: string } | undefined;
  recordFingerprint: string;
  fingerprint: string;
}) {
  const {
    storedWithLock,
    sql,
    card,
    row,
    prior,
    recordFingerprint,
    fingerprint,
  } = input;
  // A terminal response settles this exact card even if the earlier
  // live listing had an application link we never got to follow.
  const unfollowed =
    storedWithLock.hide_owner !== "closed_listing" &&
    unfollowedBoardLink(sql, card, row);
  // Only run the legacy migration shortcut when no v2 evidence baseline
  // exists yet. Once migrated, honor every change to the v3 fingerprint
  // (while silently upgrading pre-expansion v3 baselines whose record
  // fingerprint still matches).
  const alreadyMigrated =
    prior !== undefined &&
    prior.fingerprint.startsWith(CARD_FINGERPRINT_VERSION);
  const canSilentlyUpgradeLegacyV3 =
    alreadyMigrated &&
    !card.closed &&
    prior.record_fingerprint === recordFingerprint &&
    (prior.fingerprint === legacyV3CardFingerprint(card) ||
      prior.fingerprint === preInlineAgeV3CardFingerprint(card) ||
      prior.fingerprint === preSecondsV3CardFingerprint(card));
  const isProviderComplete =
    card.providerFacts !== undefined &&
    card.listingText !== undefined &&
    !card.closed;
  const canSilentlyMigrateLegacyBrowser =
    prior !== undefined &&
    !alreadyMigrated &&
    !isProviderComplete &&
    !card.closed &&
    prior.record_fingerprint === recordFingerprint &&
    row.full_read === 1 &&
    text(row.description).length > 0 &&
    (prior.fingerprint === legacyV1CardFingerprint(card) ||
      prior.fingerprint === legacyV2CardFingerprint(card) ||
      legacyBrowserCardMatchesStoredRow(sql, card, row));
  const needsRefresh =
    !alreadyMigrated && isProviderComplete
      ? unfollowed || !providerCardMatchesStoredRow(sql, card, row)
      : canSilentlyUpgradeLegacyV3 || canSilentlyMigrateLegacyBrowser
        ? unfollowed
        : (prior
            ? prior.fingerprint !== fingerprint ||
              prior.record_fingerprint !== recordFingerprint
            : legacyNeedsRead(card, row)) || unfollowed;

  return { needsRefresh };
}

function listingCardDateChanged(input: {
  card: ListingCard;
  published: number;
  storedWithLock: StoredListingWithLock;
  ownUrl: string;
  url: string;
  cardAge: string | null;
  detailAge: string | null;
}) {
  const { card, published, storedWithLock, ownUrl, url, cardAge, detailAge } =
    input;
  const dates = card.providerFacts?.facts?.postingDateEvidence;
  const publication = card.postedAt ?? card.providerFacts?.postedAt;
  const hasNewDate =
    !published &&
    !card.closed &&
    storedWithLock.hide_owner !== "closed_listing" &&
    normalizeUrl(ownUrl) === url &&
    ((publication && Number.isFinite(Date.parse(publication))) ||
      (!cardAge &&
        ((card.postedAtText && card.postedAtObservedAt) || dates?.card)) ||
      (!detailAge && dates?.detail));

  return { hasNewDate };
}

function matchListingCard(
  findJob: StatementSync,
  url: string,
  card: ListingCard,
) {
  let match =
    (findJob.get(`url:${url}`) as { job_id: number } | undefined) ??
    (findJob.get(`alias:${url}`) as { job_id: number } | undefined);
  if (!match && !url.startsWith("www.")) {
    match =
      (findJob.get(`url:www.${url}`) as { job_id: number } | undefined) ??
      (findJob.get(`alias:www.${url}`) as { job_id: number } | undefined);
  }
  let matchedById = false;
  if (!match && card.sourceJobId?.trim()) {
    match = findJob.get(
      `id:${card.sourceId}:${card.sourceJobId.trim().toLowerCase()}`,
    ) as { job_id: number } | undefined;
    matchedById = match !== undefined;
  }

  return { match, matchedById };
}
