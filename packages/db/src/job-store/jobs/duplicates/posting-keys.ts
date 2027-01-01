import type { FoundJob, JobStage } from "@nestor/contracts";
import {
  extractUrlRequisitionId,
  namesEmployerRequisition,
  normalizeRequisitionId,
} from "../../postings/requisition-ids";
import { normalizeUrl, siteOf, isSpecificApplyUrl } from "../../postings/urls";
import { employerName, rolePrefix } from "../../postings/employer-names";
import {
  employerApplyTarget,
  isEmployerOrAtsListingUrl,
} from "../../postings/apply-targets";
import { normalizeText } from "../../postings/normalize-text";
import { isNonPostingApplyUrl } from "../../postings/non-posting-urls";

export interface JobKeys {
  /** Each one alone proves the same job, strongest first. */
  strong: string[];
  /** Normalized listing URLs (canonical and any observed redirect/card aliases). */
  listingUrls: Set<string>;
  /** Canonical employer/ATS requisition IDs extracted from URLs, targets, and employer facts. */
  requisitionIds: Set<string>;
  /** Those read only from the application link, which can be a board's redirect. */
  formOnlyRequisitionIds: Set<string>;
  /** Same title, employer and place: the same job only across sites. */
  facts: string | null;
  /** Same employer and title on another board, decided with its apply target. */
  role: string | null;
  target: string | null;
  site: string;
}

export function factsKey(
  job: Pick<FoundJob, "title" | "company" | "location">,
): string | null {
  const title = normalizeText(job.title);
  const company = employerName(job.company);
  const location = normalizeText(job.location);
  return title && company && location
    ? `facts:${title}|${company}|${location}`
    : null;
}

export function keysOf(job: FoundJob): JobKeys {
  const listing = normalizeUrl(job.url);
  const strong: string[] = [];
  if (job.sourceJobId?.trim()) {
    strong.push(`id:${job.sourceId}:${job.sourceJobId.trim().toLowerCase()}`);
  }
  strong.push(`url:${listing}`);
  const listingUrls = new Set<string>([listing]);
  for (const raw of [
    ...(job.alternateUrls ?? []),
    ...(job.listingCardEvidence ? [job.listingCardEvidence.url] : []),
  ]) {
    const normalized = normalizeUrl(raw);
    if (!normalized || listingUrls.has(normalized)) continue;
    listingUrls.add(normalized);
    strong.push(`url:${normalized}`);
  }
  // A destination is candidate evidence, never a standalone listing key.
  const hasAtsFact = Boolean(job.facts?.atsProvider?.trim());
  const ownEmployerUrl =
    hasAtsFact || isEmployerOrAtsListingUrl(job.url, job.company);
  const offBoardTarget = employerApplyTarget(job.url, job.applyUrl);
  const target =
    offBoardTarget ??
    (ownEmployerUrl &&
    job.applyUrl &&
    isSpecificApplyUrl(job.applyUrl) &&
    normalizeUrl(job.applyUrl) !== listing
      ? normalizeUrl(job.applyUrl)
      : null);
  const { requisitionIds, formOnlyRequisitionIds } = postingRequisitionKeys({
    job,
    ownEmployerUrl,
    offBoardTarget,
    hasAtsFact,
  });
  return {
    strong,
    listingUrls,
    requisitionIds,
    formOnlyRequisitionIds,
    facts: factsKey(job),
    role: rolePrefix(job.company, job.title),
    target,
    site: siteOf(job.url),
  };
}

export type KeyMatch = {
  job_id: number;
  stage: JobStage;
  found_by: string | null;
};

function postingRequisitionKeys(input: {
  job: FoundJob;
  ownEmployerUrl: boolean;
  offBoardTarget: string | null;
  hasAtsFact: boolean;
}) {
  const { job, ownEmployerUrl, offBoardTarget, hasAtsFact } = input;
  const requisitionIds = new Set<string>();
  const formRequisitionIds = new Set<string>();
  const addUrlReq = (
    raw: string,
    trustedEmployer: boolean,
    into: Set<string> = requisitionIds,
  ) => {
    if (isNonPostingApplyUrl(raw)) return;
    const extracted = extractUrlRequisitionId(raw);
    if (extracted && namesEmployerRequisition(extracted, trustedEmployer)) {
      // An ATS parameter names the employer's posting wherever it appears.
      (extracted.explicitAtsParam ? requisitionIds : into).add(extracted.id);
    }
  };
  addUrlReq(job.url, ownEmployerUrl);
  if (job.applyUrl)
    addUrlReq(job.applyUrl, offBoardTarget !== null, formRequisitionIds);
  for (const alt of job.alternateUrls ?? []) {
    addUrlReq(alt, hasAtsFact || isEmployerOrAtsListingUrl(alt, job.company));
  }
  if (ownEmployerUrl && job.sourceJobId?.trim()) {
    const id = normalizeRequisitionId(job.sourceJobId);
    if (id) requisitionIds.add(id);
  }
  if (job.facts?.employerPosting) {
    addUrlReq(job.facts.employerPosting.pageUrl, true);
    const empId = normalizeRequisitionId(job.facts.employerPosting.sourceJobId);
    if (empId) requisitionIds.add(empId);
  }
  const formOnlyRequisitionIds = new Set<string>();
  for (const id of formRequisitionIds) {
    if (!requisitionIds.has(id)) formOnlyRequisitionIds.add(id);
    requisitionIds.add(id);
  }
  return { requisitionIds, formOnlyRequisitionIds };
}
