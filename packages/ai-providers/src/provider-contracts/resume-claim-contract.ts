/** Resume lines the model checks against the candidate's evidence. */
export interface ResumeClaimCheckInput {
  signal?: AbortSignal;
  /** Remaining writer budget for this nested validation call. */
  timeoutMs?: number;
  /** How far the person allowed the resume to stretch. */
  tailoringStrength: string;
  job: {
    title: string;
    company: string;
    description: string;
    /** The posting's duties and qualifications, as listed. */
    requirements?: ReadonlyArray<string>;
  };
  /** The candidate's evidence, each entry with an id the verdict can cite. */
  evidence: ReadonlyArray<{ id: string; text: string }>;
  resumeText: string | null;
  /** All visible lines, including other batches, for repetition and context. */
  resumeLines?: ReadonlyArray<{ section: string; text: string }>;
  /** At most one batch; callers split larger sets. */
  claims: ReadonlyArray<{ id: string; section: string; text: string }>;
}

export interface ResumeClaimCheckResult {
  id: string;
  verdict: "supported" | "stretch" | "unsupported";
  reason: string;
  evidenceIds: string[];
  /**
   * For a stretch or an unsupported line: the line rewritten to claim only
   * what the evidence backs, or "" when nothing in it can be kept. Null when
   * no fix was given.
   */
  fix: string | null;
  /**
   * A short note, addressed to the candidate, when the line is not finished
   * resume writing (a keyword list, a fragment, filler, first-person prose).
   */
  style?: string | null;
}
