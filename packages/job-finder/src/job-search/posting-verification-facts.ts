import type {
  CandidateProfile,
  EligibilityConflictBehavior,
  FitCompanyApplicationHistory,
  JobDetail,
} from "@nestor/contracts";
import type { PriorPostingSendMatch } from "@nestor/db/applications";
import { isSpecificApplyUrl } from "@nestor/db/job-store";

/** Recorded prior application snapshot for one posting, supplied as facts to the reader model. */
export interface PriorPostingApplicationFact {
  state: string;
  postingClosed: boolean;
  disposition: string | null;
  error: string | null;
}

const normalizedHostOf = (url: string | null | undefined): string | null => {
  if (!url?.trim()) return null;
  const parsed = URL.parse(url.trim());
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  return parsed.hostname.toLowerCase().replace(/^www\./u, "");
};
export function recordedCompanyHistory(
  history: FitCompanyApplicationHistory | undefined,
) {
  return history &&
    (history.priorSends.length ||
      history.priorStops.length ||
      history.recordedOutcomes?.length ||
      history.priorPostingReads?.length)
    ? history
    : undefined;
}

export function postingEligibilityInstructions(
  eligibilityConflictPolicy: EligibilityConflictBehavior,
) {
  // Under "ask_once" and "always_apply" Apply settles a conflict on the
  // form for a job the person selected, so the read retains the posting.
  const conflictSettledAtApply = eligibilityConflictPolicy !== "skip";
  const extraInstructions: string[] = [
    conflictSettledAtApply
      ? `${
          eligibilityConflictPolicy === "always_apply"
            ? "The person explicitly selected this job and authorized applying with their real, accurate details even when the posting states a location, residence, work-permit/authorization, or spoken/written language requirement that conflicts with their profile."
            : "The person explicitly selected this job and chose to be asked once, during Apply, about any location, residence, work-permit/authorization, or spoken/written language requirement that conflicts with their profile."
        } Do NOT reject with category 'place' or for required spoken/written language under 'person_exclusion' — retain the posting (still record employerPageLocation if observed) so Apply can open the form and answer honestly. Report a rejection (via extract_jobs rejected or save_jobs_from_data rejection) ONLY for: category 'closed' ONLY if the posting itself is proven closed, expired, filled, or removed; category 'not_a_listing' if it is a waitlist, closed intake, or talent pool; category 'person_exclusion' ONLY for (1) recorded prior sends or send-ledger history confirming this exact posting or requisition was already submitted (exclusionKind: 'duplicate') or (2) an active employer cooldown, re-application waiting period, or exhausted application cap (exclusionKind: 'cooldown'); category 'unreadable' if the live posting cannot be loaded or verified. Never reject for a low fit score, location ambiguity, ordinary role fit, skill gaps, salary, or preferences.`
      : "Report a rejection (via extract_jobs rejected or save_jobs_from_data rejection) ONLY for hard unavailability or ineligibility: category 'closed' ONLY if the posting itself is proven closed, expired, filled, or removed (never for a live/open posting that only excludes the candidate by location, residence, or work authorization); category 'not_a_listing' if it is a waitlist, closed intake, or talent pool not accepting active applications for an open role; category 'place' if the live/open posting or employer page states an explicit country, region, physical-residence, or work-authorization restriction that excludes this candidate given their location, citizenship, work eligibility, relocation regions, country fallbacks, and saved answers; category 'person_exclusion' if (1) recorded prior sends or send-ledger history confirm this exact posting or requisition was already submitted (set exclusionKind: 'duplicate'; matching posting/apply/authoritative submission URL or requisition ID; if only employer and a generic title match on different URLs, confirm on the live posting whether it is actually the same requisition rather than a distinct open vacancy), (2) an active employer cooldown, re-application waiting period, or exhausted application cap applies given recorded company history and today's UTC date (set exclusionKind: 'cooldown'), or (3) the posting states an explicit required spoken/written language (such as fluent/C1 German or native French) that the candidate lacks according to their recorded spokenLanguages or savedAnswers (set exclusionKind: 'language'; never merely because the posting is written in another language when no language requirement excludes them or spokenLanguages is unstated); category 'unreadable' if the live posting cannot be loaded or verified. A low fit score, location ambiguity (such as 'Remote' without an explicit exclusion), ordinary role fit, skill gaps, salary, or preferences is NEVER an eligibility conflict — do not reject for those. Write every rejection reason directly to the person using 'you' and 'your' — never refer to them in the third person as 'the candidate', 'he', 'she', 'him', 'her', or 'their'.",
  ];
  return { conflictSettledAtApply, extraInstructions };
}

export function appendDirectApplyDestination(
  job: JobDetail,
  extraInstructions: string[],
) {
  const extraHostnames: string[] = [];
  let directExternalApplyUrl: string | undefined;
  let directUrlInstruction: string | undefined;
  const applyUrl = job.applyUrl?.trim();
  if (applyUrl && applyUrl !== job.url) {
    const parsedApplyUrl = URL.parse(applyUrl);
    if (
      parsedApplyUrl &&
      (parsedApplyUrl.protocol === "http:" ||
        parsedApplyUrl.protocol === "https:")
    ) {
      extraHostnames.push(parsedApplyUrl.hostname);
      const listingHost = normalizedHostOf(job.url);
      const applyHost = normalizedHostOf(applyUrl);
      if (
        isSpecificApplyUrl(applyUrl) &&
        listingHost !== null &&
        applyHost !== null &&
        applyHost !== listingHost
      ) {
        directExternalApplyUrl = applyUrl;
        directUrlInstruction = `Opened the direct employer application URL on record (${applyUrl}) directly to confirm live open status, exact employer hiring locations, required languages, and application-entry rules without an extra board hop; preserve the complete vacancy description in description. The original board listing URL on record is ${job.url} if this direct employer URL fails to load, redirects away, or omits the vacancy description.`;
        extraInstructions.push(directUrlInstruction);
      } else {
        extraInstructions.push(
          `Direct employer application URL on record for this posting: ${applyUrl}. If the board page does not itself confirm live application availability and exact employer hiring locations (for example, an aggregator listing whose description text stays cached or uses a broad region label), open this employer URL (or follow the page's Apply link) to confirm live open status and eligibility while keeping the complete vacancy description in description.`,
        );
      }
    }
  }
  return { extraHostnames, directExternalApplyUrl, directUrlInstruction };
}

export function appendCurrentPostingFacts(
  extraInstructions: string[],
  job: JobDetail,
  {
    profile,
    conflictSettledAtApply,
    sameUrlLedgerMatches,
    companyHistory,
  }: {
    profile: CandidateProfile;
    conflictSettledAtApply: boolean;
    sameUrlLedgerMatches: readonly PriorPostingSendMatch[];
    companyHistory: FitCompanyApplicationHistory | undefined;
  },
) {
  if (profile.spokenLanguages.length > 0 && !conflictSettledAtApply) {
    extraInstructions.push(
      `Candidate recorded spoken languages from Profile (compare against any explicit required spoken/written language on the posting; reject with category 'person_exclusion' and exclusionKind 'language' when an explicit required language is missing from this list and not established in savedAnswers): ${JSON.stringify(
        profile.spokenLanguages.map(({ language, proficiency, notes }) => ({
          language,
          proficiency,
          ...(notes ? { notes } : {}),
        })),
      )}`,
    );
  }
  const locationFacts = storedLocationFacts(job);
  extraInstructions.push(
    `Stored location facts for this posting (verify directly against the live employer posting's header, location metadata, full body, and apply destination): ${JSON.stringify(locationFacts)}`,
  );
  if (job.stageNote?.trim()) {
    extraInstructions.push(
      `Stored stage note for this posting (prior note only — verify current status directly on the live page): ${JSON.stringify(job.stageNote.trim())}.`,
    );
  }
  if (sameUrlLedgerMatches.length > 0) {
    extraInstructions.push(
      `Send-ledger matches for this posting's URLs. Check the employer's requisition and applied list. Different roles may share a form and the same role can appear under different board titles. A prior uncertain send needs receipt evidence. If confirmed already submitted for this exact posting, reject immediately with category 'person_exclusion' without writing a resume. Records: ${JSON.stringify(sameUrlLedgerMatches)}`,
    );
  }
  if (companyHistory) {
    if (companyHistory.priorPostingReads?.length) {
      extraInstructions.push(
        "priorPostingReads are dated notes. Verify any restrictions against the current posting and the person's current facts. A different role can have different requirements. A posting read is never evidence of a send.",
      );
    }
    extraInstructions.push(
      `Recorded company application history for ${job.company} (includes send ledger — check priorSends for an already-submitted duplicate of this exact posting or requisition by URL or requisition ID; if only employer and a generic title match on different URLs, confirm on the live posting whether it is actually the same requisition before rejecting; also compare dates against today's UTC date and inspect both the posting and any visible application-entry/form notice without submitting for active employer cooldowns or multi-role application caps): ${JSON.stringify(companyHistory)}`,
    );
  }
  return locationFacts;
}

export function appendPriorApplication(
  extraInstructions: string[],
  priorApplication: PriorPostingApplicationFact | undefined,
) {
  if (priorApplication) {
    extraInstructions.push(
      `Stored prior application record for this posting (prior history only — verify current status directly on the live employer page before deciding whether to reject): ${JSON.stringify(priorApplication)}.`,
    );
  }
}

export function appendPriorFit(
  extraInstructions: string[],
  job: JobDetail,
  eligibilityConflictPolicy: EligibilityConflictBehavior,
  conflictSettledAtApply: boolean,
) {
  const fitParts: string[] = [];
  if (job.fitScore !== null) fitParts.push(`fitScore=${job.fitScore}`);
  if (job.fitStale) fitParts.push("fitStale=true");
  if (job.fit?.closed) fitParts.push("fitClosed=true");
  if (job.fit?.eligibility)
    fitParts.push(`fitEligibility=${JSON.stringify(job.fit.eligibility)}`);
  if (job.fit?.limit)
    fitParts.push(`fitLimit=${JSON.stringify(job.fit.limit)}`);
  if (job.fitShort?.trim())
    fitParts.push(`fitShort=${JSON.stringify(job.fitShort.trim())}`);
  const fitSummary = job.fit?.summary?.trim() || job.fitSummary?.trim();
  if (fitSummary) fitParts.push(`fitSummary=${JSON.stringify(fitSummary)}`);
  appendFitWarning(extraInstructions, job, {
    fitParts,
    eligibilityConflictPolicy,
    conflictSettledAtApply,
  });
  return { fitParts, fitSummary };
}

function appendFitWarning(
  extraInstructions: string[],
  job: JobDetail,
  {
    fitParts,
    eligibilityConflictPolicy,
    conflictSettledAtApply,
  }: {
    fitParts: string[];
    eligibilityConflictPolicy: EligibilityConflictBehavior;
    conflictSettledAtApply: boolean;
  },
) {
  if (fitParts.length > 0) {
    const flaggedEligibility =
      job.fit?.limit?.kind === "eligibility" ||
      job.fit?.limit?.kind === "eligibility_unconfirmed" ||
      job.fit?.eligibility?.assessment === "blocked" ||
      job.fit?.eligibility?.assessment === "review";
    extraInstructions.push(
      flaggedEligibility
        ? conflictSettledAtApply
          ? `Stored prior fit assessment flagged an eligibility restriction for this posting (prior assessment only — the person explicitly selected this job under ${eligibilityConflictPolicy === "always_apply" ? "always-apply" : "ask-once, so Apply asks them about any conflict"}; verify live open status and record employerPageLocation if observed, without rejecting for location/permit/language): ${fitParts.join("; ")}.`
          : `Stored prior fit assessment flagged an eligibility restriction for this posting (prior assessment only — a low fit score alone is never an eligibility conflict; verify directly on the live employer posting's header, location metadata, full body, and apply page; if the live employer posting confirms an explicit restriction excluding this candidate, report rejection category 'place' — never 'closed'; if live evidence shows the candidate is eligible or location is ambiguous, retain the posting): ${fitParts.join("; ")}.`
        : `Stored prior fit assessment for this posting (prior assessment only — a low fit score is never itself an eligibility conflict; verify eligibility directly on the live employer page before deciding whether to reject): ${fitParts.join("; ")}.`,
    );
  }
}

export function appendPriorAvailability(
  extraInstructions: string[],
  job: JobDetail,
) {
  if (job.facts.atsAvailabilityEvidence) {
    extraInstructions.push(
      `Prior structured ATS availability check: ${job.facts.atsAvailabilityEvidence.detail} Verify live open status directly on the employer page.`,
    );
  }
  if (job.facts.applyLinkRedirectEvidence) {
    extraInstructions.push(
      `Prior apply-link redirect observation: following ${job.facts.applyLinkRedirectEvidence.requestedUrl} landed on ${job.facts.applyLinkRedirectEvidence.landedUrl} at ${job.facts.applyLinkRedirectEvidence.observedAt}. Verify whether this vacancy is still open or closed.`,
    );
  }
  if (job.facts.activeFeedEvidence?.absentFromLatestCompleteRead) {
    extraInstructions.push(
      `Active employer feed observation: this posting was last seen on ${job.facts.activeFeedEvidence.sourceLabel} at ${job.facts.activeFeedEvidence.lastSeenAt} and was absent from the latest complete active-openings feed read at ${job.facts.activeFeedEvidence.lastCompleteReadAt}. Verify whether it is still accepting applications.`,
    );
  }
}

function storedLocationFacts(job: JobDetail): Record<string, unknown> {
  const locationFacts: Record<string, unknown> = {
    location: job.location,
    ...(job.workModes.length > 0 ? { workModes: job.workModes } : {}),
    ...(job.postedAt ? { postedAt: job.postedAt } : {}),
    ...(job.facts.sourcePostingDates?.length
      ? { sourcePostingDates: job.facts.sourcePostingDates }
      : {}),
    ...(job.facts.listingLocation
      ? { listingLocation: job.facts.listingLocation }
      : {}),
    ...(job.facts.listingCardText
      ? { listingCardText: job.facts.listingCardText }
      : {}),
    ...(job.facts.employerPageLocation
      ? { employerPageLocation: job.facts.employerPageLocation }
      : {}),
    ...(job.facts.employerPosting
      ? { employerPosting: job.facts.employerPosting }
      : {}),
    ...(job.facts.atsAvailabilityEvidence
      ? { atsAvailabilityEvidence: job.facts.atsAvailabilityEvidence }
      : {}),
    ...(job.facts.applyLinkRedirectEvidence
      ? { applyLinkRedirectEvidence: job.facts.applyLinkRedirectEvidence }
      : {}),
    ...(job.facts.activeFeedEvidence?.absentFromLatestCompleteRead
      ? { activeFeedEvidence: job.facts.activeFeedEvidence }
      : {}),
  };
  return locationFacts;
}
