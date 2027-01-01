import {
  isActiveOpeningsListingUrl,
  listsOnlyActiveOpeningsForUrl,
} from "@nestor/browser-agent/public-board-feed";
import {
  JOB_FIT_BANDS,
  jobSiteLabel,
  type JOB_COMMANDS,
  type JobCommandOutputs,
} from "@nestor/contracts";
import type { JobSitesStore } from "@nestor/db/job-store";
import { z } from "zod";
import { providerBoardKeyForUrl } from "../probing/source-probe-address";
import { hasListingName } from "../../job-search/known-postings/known-postings";

type Query = z.output<typeof JOB_COMMANDS.list_source_leads.input>;
type Page = JobCommandOutputs["list_source_leads"];
type Lead = Page["rows"][number];
type Job = Lead["example"] & { company: string };
type IndexedLead = { lead: Lead; text: string };

// Require a supported posting or listing and a public listing feed on the
// same host. A detail endpoint alone is insufficient. Only the path can
// supply the employer, never a query parameter or fragment.
function landingUrl(raw: string): string | null {
  const parsed = URL.parse(raw);
  if (
    !parsed ||
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !isActiveOpeningsListingUrl(raw)
  )
    return null;
  let candidate = `https://${parsed.hostname}`;
  for (const segment of parsed.pathname.split("/").filter(Boolean)) {
    try {
      if (!/^[\p{L}\p{M}\p{N}._~ -]+$/u.test(decodeURIComponent(segment)))
        return null;
    } catch {
      return null;
    }
    candidate += `/${segment}`;
    if (listsOnlyActiveOpeningsForUrl(candidate)) return candidate;
  }
  return null;
}

function compare(a: Pick<Lead, "goodFits" | "jobs" | "url">, b: typeof a) {
  return (
    b.goodFits - a.goodFits ||
    b.jobs - a.jobs ||
    (a.url < b.url ? -1 : a.url > b.url ? 1 : 0)
  );
}

// Historical listing text can itself contain a posting or apply link.
function displayText(value: string) {
  return value.replace(/https?:\/\/\S+/giu, "").trim();
}

function collectLandingPageJobs(sites: JobSitesStore) {
  const byUrl = new Map<string, Map<number, Job>>();
  for (const row of sites.sourceLeadHistory()) {
    const { jobId, title, company, location, fitScore } = row;
    const urls = new Set([
      row.url,
      row.applyUrl,
      row.sightingUrl,
      row.sightingApplyUrl,
    ]);
    for (const raw of urls) {
      const url = raw && landingUrl(raw);
      if (!url) continue;
      const jobs = byUrl.get(url) ?? new Map<number, Job>();
      jobs.set(jobId, {
        jobId,
        title: displayText(title),
        company: displayText(company),
        location: (location && displayText(location)) || null,
        fitScore,
      });
      byUrl.set(url, jobs);
    }
  }

  return byUrl;
}

function indexHistory(sites: JobSitesStore): IndexedLead[] {
  const byUrl = collectLandingPageJobs(sites);

  // Resolve each distinct landing page once, using the same saved-site
  // index and alias identity as the recommendation card.
  if (!byUrl.size) return [];
  const boards = new Map<string, { urls: string[]; jobs: Map<number, Job> }>();
  for (const { identity, url, saved } of sites.matchRecommendations(
    [...byUrl.keys()].sort(),
    providerBoardKeyForUrl,
  )) {
    if (saved) continue;
    const jobs = byUrl.get(url)!;
    const board = boards.get(identity);
    if (!board) boards.set(identity, { urls: [url], jobs });
    else {
      board.urls.push(url);
      for (const [id, job] of jobs) board.jobs.set(id, job);
    }
  }
  const index: IndexedLead[] = [];
  for (const { urls, jobs } of boards.values()) {
    const url = urls[0]!;
    let best: Job | undefined;
    let goodFits = 0;
    const terms = [...urls];
    for (const job of jobs.values()) {
      if ((job.fitScore ?? -1) >= JOB_FIT_BANDS.good) goodFits++;
      if (
        !best ||
        (job.fitScore ?? -1) > (best.fitScore ?? -1) ||
        (job.fitScore === best.fitScore && job.jobId > best.jobId)
      )
        best = job;
      terms.push(job.company, job.title, job.location ?? "");
    }
    if (!best) continue;
    const { company, ...example } = best;
    const label =
      company.length <= 300 && hasListingName(company)
        ? company
        : jobSiteLabel(url);
    index.push({
      lead: { url, label, jobs: jobs.size, goodFits, example },
      text: terms.join("\n").toLowerCase(),
    });
  }
  return index.sort((a, b) => compare(a.lead, b.lead));
}

const cursorSchema = z.tuple([
  z.number().int().nonnegative(),
  z.number().int().positive(),
  z.string(),
]);

export function createSourceLeadReader(sites: JobSitesStore) {
  let cache: { revision: string; index: IndexedLead[] } | undefined;
  return ({ text, cursor, limit }: Query): Page => {
    const revision = sites.sourceLeadRevision();
    const index =
      cache?.revision === revision ? cache.index : indexHistory(sites);
    if (revision !== null) cache = { revision, index };

    const words = text.toLowerCase().split(/\s+/u);
    const matches = text
      ? index.filter((item) => words.every((word) => item.text.includes(word)))
      : index;
    let start = 0;
    if (cursor !== null) {
      const [goodFits, jobs, url] = cursorSchema.parse(
        JSON.parse(Buffer.from(cursor, "base64url").toString()),
      );
      const after = { goodFits, jobs, url };
      while (
        start < matches.length &&
        compare(matches[start]!.lead, after) <= 0
      )
        start++;
    }
    const rows = matches.slice(start, start + limit).map(({ lead }) => lead);
    const last = rows.at(-1);
    const nextCursor =
      last && start + rows.length < matches.length
        ? Buffer.from(
            JSON.stringify([last.goodFits, last.jobs, last.url]),
          ).toString("base64url")
        : null;
    return { total: matches.length, rows, nextCursor };
  };
}
