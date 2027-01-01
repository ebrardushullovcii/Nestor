import { type KnownJobUrlLookup } from "@nestor/contracts";

export type KnownPostingStatus =
  | "applied"
  | "shortlisted"
  | "resume"
  | "hidden"
  | "saved";

export interface KnownPostingMatch {
  status: KnownPostingStatus;
  /** True when post-`found` (shortlisted/resume/applied/hidden) or holding an active/terminal application. */
  locked: boolean;
  /** How persisted state matched this posting. */
  matchedBy: "url" | "source_job_id" | "company_title";
  /** False when an unapplied saved row lacks a complete full read and still needs reading. */
  complete?: boolean;
}

export interface KnownPostingQuery {
  url?: string | null | undefined;
  sourceId?: string | null | undefined;
  sourceJobId?: string | null | undefined;
  company?: string | null | undefined;
  title?: string | null | undefined;
  /** Raw visible lines from a listing card for source-scoped normalized (company, title) matching. */
  cardLines?: readonly string[] | undefined;
}

export type KnownPostingDetailsLookup = (
  queries: readonly KnownPostingQuery[],
) => Promise<ReadonlyMap<number, KnownPostingMatch>>;

export interface KnownJobUrlLookupWithDetails extends KnownJobUrlLookup {
  lookupKnownPostings?: KnownPostingDetailsLookup;
}
