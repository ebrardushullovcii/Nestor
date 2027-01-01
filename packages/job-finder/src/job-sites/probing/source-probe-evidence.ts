import type { JobPosting } from "@nestor/contracts";

export interface SourceJob {
  title: string;
  /** Published body retained separately from the list of openings. */
  description?: string;
  location: string | null;
  url: string | null;
  company: string | null;
  postedAt?: string | null;
  validThrough?: string | null;
  department?: string | null;
  employmentType?: string | null;
  /** Visible row accompanying a published record at the same address. */
  pageContext?: string;
  workFacts?: Record<string, unknown>;
  sourceJobId?: string;
  unverified?: boolean;
}

export interface SourcePageLink {
  kind: "inventory_card" | "portal" | "directory" | "link" | "iframe";
  url: string;
  label: string;
  context?: string;
  companyHint?: string;
  locationHint?: string;
  postedAt?: string;
  providerTarget?: "posting" | "board";
  sourceJobId?: string;
  listingText?: string;
}

export interface ProbeEvidence {
  reusedThisTurn?: boolean;
  evidence: "feed" | "page" | null;
  /** True when evidence came from a public ATS feed that only serves active openings. */
  activeFeedVerified?: boolean;
  feed?: {
    url: string | null;
    statusCode: number | null;
    warning: string | null;
  };
  sampleJobs: SourceJob[];
  pageLinks?: SourcePageLink[];
  pageControls?: string[];
  htmlTruncated?: boolean;
  url: string;
  canonicalUrl: string | null;
  reachable: boolean;
  statusCode: number | null;
  detectedProvider: string | null;
  sampleJobCount: number | null;
  sampleTitles: string[];
  sampleLocations: string[];
  antiBotDetected: boolean;
  antiBotReason: string | null;
  error: string | null;
}

export interface JobSourceProbeResult extends ProbeEvidence {
  alreadyAdded: boolean;
  existingUrls: string[];
}

export type PublicRead = (
  kind: "feed" | "page" | "probe",
  url: string,
  load: () => Promise<ProbeEvidence>,
) => Promise<ProbeEvidence>;

export function jobSamples(
  sampleJobs: SourceJob[],
  sampleJobCount: number | null,
) {
  return {
    sampleJobCount,
    sampleJobs,
    sampleTitles: [...new Set(sampleJobs.map((job) => job.title))],
    sampleLocations: [
      ...new Set(
        sampleJobs.flatMap((job) =>
          job.location && job.location.toLowerCase() !== "unknown"
            ? [job.location]
            : [],
        ),
      ),
    ],
  };
}

export type ProbeJobSourcesUrlHandler = (input: {
  rawUrl: string;
  canonicalUrl: string;
  signal?: AbortSignal | undefined;
}) => Promise<ProbeEvidence>;

export interface ProbeInput {
  read?: PublicRead | undefined;
  rawUrl: string;
  boardLabel?: string | null | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  probeUrl?: ProbeJobSourcesUrlHandler | undefined;
  /** Only a deliberate save requests records. Keep them out of probe JSON. */
  selection?: Map<string, JobPosting | null>;
}
