import { type SourceJob } from "../probing/source-probe-evidence";
import {
  publishedRecords,
  extractJsonLdJobSamples,
} from "../probing/source-probe-page-evidence";
import { detectAntiBotResponse } from "../probing/source-probe-http";
import { probeStructuredAtsPosting } from "@nestor/browser-agent/public-board-feed";
import {
  extractListingDetailFromHtml,
  htmlToPlainText,
} from "@nestor/browser-agent/listing-detail-extraction";
import { normalizeJobIdentityUrl } from "@nestor/job-list-policy/identity";
import {
  JobPostingSchema,
  type JobPosting,
  type ListingSearchReader,
} from "@nestor/contracts";

export function publishedPosting(row: SourceJob, url: string): JobPosting {
  // Use only this row. Nearby requisitions can have identical titles.
  const record = publishedRecords.get(row);
  const detail =
    record &&
    extractListingDetailFromHtml({
      html: `<script type="application/ld+json">${JSON.stringify(record)}</script>`,
      url,
    });
  const posted = Date.parse(row.postedAt ?? "");
  return JobPostingSchema.parse({
    source: "target_site",
    sourceJobId: row.sourceJobId?.trim() || url,
    collectionMethod: "careers_page",
    canonicalUrl: url,
    title: row.title,
    company: detail?.company || row.company?.trim() || "Company not stated",
    location: row.location || detail?.location || "Unknown",
    workMode: detail?.workModeHints ?? [],
    ...publishedPostingApplication(row, url, { record, detail, posted }),
  });
}

export function hasBody(job: JobPosting) {
  return !!job.description.trim() && job.description.trim() !== job.title;
}

export async function readOpeningDetail(
  reader: ListingSearchReader,
  {
    board,
    job,
    evidence,
    linkOnly,
  }: { board: string; job: JobPosting; evidence: string[]; linkOnly: boolean },
): Promise<JobPosting | null> {
  const url = job.canonicalUrl;
  const probe = await probeStructuredAtsPosting(reader, url);
  if (probe.status === "unavailable") return null;
  if (probe.status === "found") {
    const ats = probe.posting;
    if (ats.providerClosed) return null;
    evidence.push(
      `Provider locations: ${JSON.stringify(ats.locationDetails)}`,
      `Provider metadata: ${JSON.stringify(ats.metadata)}`,
    );
    return postingFromProvider(job, ats);
  }
  const { html, finalUrl } = await reader.readPage(url, {
    signal: reader.signal,
  });
  return postingFromPage({
    html,
    finalUrl,
    url,
    board,
    job,
    evidence,
    linkOnly,
  });
}

function postingFromProvider(
  job: JobPosting,
  ats: Extract<
    Awaited<ReturnType<typeof probeStructuredAtsPosting>>,
    { status: "found" }
  >["posting"],
): JobPosting {
  return JobPostingSchema.parse({
    ...job,
    sourceJobId: ats.sourceJobId || job.sourceJobId,
    canonicalUrl: ats.canonicalUrl,
    applicationUrl: ats.applicationUrl ?? job.applicationUrl,
    title: ats.title,
    company: ats.company || job.company,
    location: ats.location || job.location,
    workMode: ats.workModes.length ? ats.workModes : job.workMode,
    description: ats.description,
    salaryText: ats.salaryText ?? job.salaryText,
    employmentType: ats.employmentType ?? job.employmentType,
    department: ats.department ?? job.department,
    team: ats.team ?? job.team,
    postedAt: ats.postedAt ?? job.postedAt,
    atsProvider: ats.provider,
  });
}
function postingFromPage({
  html,
  finalUrl,
  url,
  board,
  job,
  evidence,
  linkOnly,
}: {
  html: string;
  finalUrl: string;
  url: string;
  board: string;
  job: JobPosting;
  evidence: string[];
  linkOnly: boolean;
}): JobPosting | null {
  const landed = normalizeJobIdentityUrl(finalUrl);
  if (landed === normalizeJobIdentityUrl(board) && url !== board) return null;
  const { sampleJobs } = extractJsonLdJobSamples(html, finalUrl);
  const row = findOpeningRow(sampleJobs, { finalUrl, url, landed });
  // A link in Assistant research can lead to a real posting, but the text
  // of an ordinary destination alone is not a published vacancy.
  if (linkOnly && !row) return null;
  if (sampleJobs.length && !row)
    throw new Error(
      "The page returned other postings instead of this opening.",
    );
  const detail = row && publishedPosting(row, finalUrl);
  const visible = htmlToPlainText(html, { stripPageChrome: true });
  const published = detail && hasBody(detail) ? detail.description : null;
  if (!published && sampleJobs.length > 1)
    throw new Error(
      "The page showed several postings without a description for this opening.",
    );
  if (!published && detectAntiBotResponse(200, new Headers(), html).detected)
    throw new Error("The listing showed a verification challenge.");
  if (row?.workFacts)
    evidence.push(`Detail JobPosting: ${JSON.stringify(row.workFacts)}`);
  if (published && visible && visible !== published)
    evidence.push(`Visible listing page: ${visible}`);
  return mergeOpeningDetail({ job, finalUrl, row, detail, published, visible });
}
function mergeOpeningDetail({
  job,
  finalUrl,
  row,
  detail,
  published,
  visible,
}: {
  job: JobPosting;
  finalUrl: string;
  row: SourceJob | undefined;
  detail: JobPosting | undefined;
  published: string | null;
  visible: string;
}): JobPosting {
  return {
    ...job,
    canonicalUrl: finalUrl,
    sourceJobId: row?.sourceJobId || job.sourceJobId,
    title: detail?.title ?? job.title,
    company:
      detail && detail.company !== "Company not stated"
        ? detail.company
        : job.company,
    location:
      detail && detail.location !== "Unknown" ? detail.location : job.location,
    workMode: detail?.workMode.length ? detail.workMode : job.workMode,
    salaryText: detail?.salaryText ?? job.salaryText,
    employmentType: detail?.employmentType ?? job.employmentType,
    postedAt: detail?.postedAt ?? job.postedAt,
    applicationUrl: detail?.applicationUrl ?? job.applicationUrl,
    description: published || visible,
  };
}
function publishedPostingApplication(
  row: SourceJob,
  url: string,
  {
    record,
    detail,
    posted,
  }: {
    record: Record<string, unknown> | undefined;
    detail: ReturnType<typeof extractListingDetailFromHtml> | undefined;
    posted: number;
  },
) {
  return {
    applyPath: "unknown" as const,
    applicationUrl: record?.directApply === true ? url : null,
    easyApplyEligible: false,
    postedAt: Number.isFinite(posted) ? new Date(posted).toISOString() : null,
    discoveredAt: new Date().toISOString(),
    salaryText: detail?.salaryText ?? null,
    employmentType: detail?.employmentType ?? null,
    description: detail?.description ?? row.description ?? "",
  };
}

function findOpeningRow(
  sampleJobs: SourceJob[],
  {
    finalUrl,
    url,
    landed,
  }: {
    finalUrl: string;
    url: string;
    landed: ReturnType<typeof normalizeJobIdentityUrl>;
  },
) {
  return (
    sampleJobs.find((item) => item.url === finalUrl) ??
    sampleJobs.find((item) => item.url === url) ??
    sampleJobs.find(
      (item) => item.url && normalizeJobIdentityUrl(item.url) === landed,
    ) ??
    (sampleJobs.length === 1 && !sampleJobs[0]?.url ? sampleJobs[0] : undefined)
  );
}
