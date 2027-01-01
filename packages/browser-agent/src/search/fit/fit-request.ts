import { LANGUAGE_REQUIREMENT_RULE } from "../../shared-eligibility";
import type { z } from "zod";
import {
  FIT_SHORT_MAX,
  JOB_FIT_BANDS,
  type EligibilityConflictBehavior,
  type FitCompanyApplicationHistory,
  type JobFitUpdate,
  type JobDetail,
  type SearchFitInput,
} from "@nestor/contracts";
import { fingerprint } from "../listing-html";
import { atsProviderForUrl } from "../public-board-feed";
import { candidateEligibility } from "../candidate-eligibility";
import { buildListingFitPerson } from "../listing-fit-person";
import type { fitSchema } from "../listing-fit-response";
import { fitCountryCodes } from "../fit-country-codes";
import { withoutRepeatedBlocks } from "../prompt-material";
import { buildFitEligibilityInstructions } from "../fit-eligibility-instructions";
import {
  type ListingEngineModel,
  canonicalizeStableValue,
} from "../model/ask-model";

const FIT_WORK_ELIGIBILITY = buildFitEligibilityInstructions(
  JOB_FIT_BANDS.stretch,
);

export const FIT_INSTRUCTION = `${FIT_WORK_ELIGIBILITY}

Judge each listing independently using its full description and confirmed candidate facts. Reconstruct array descriptions by looking up numeric keys in descriptionBlocks and append matching descriptionEndings. Compare concrete duties and essential requirements with saved roles, projects, certifications and resume facts. Structured profile edits take precedence. Infer seniority from scope and support specialty experience with role or project evidence, not total yearsExperience. Collaborating with another craft or implementing its outputs does not prove proficiency in it: when a role requires day-one excellence in a distinct core discipline (e.g. visual design alongside coding) absent from the profile, score Upper Stretch or lower, not Good. Distinguish learnable skills and preferred or bonus qualifications from requirements. Keep mandatory qualifications separate from alternatives. When the employer accepts alternatives, one supported option suffices. Never report a missing preference or an unused option as a required gap. Weigh concrete transferable evidence when the employer explicitly accepts comparable education or experience, or willingness to learn or switch. Never assume willingness or current proficiency. In why, attribute material alternatives to the employer and say when the person's willingness is unknown. Missing evidence is uncertainty. Explicit contradictory facts are conflicts. Never invent exclusions, requirements, skills or experience. A card, title-only result or stub without duties can't establish Good or Strong even if marked complete. Explain missing evidence.

Compare core daily work to the request and explicit exclusions. Welcome transferable stacks for broad requests. Distinguish focused requests from broad requests: when the person targets a specific specialty, primary stack, or product domain (rather than a broad generalist search), score listings whose core daily duties and primary stack match that specialty decisively above generic generalist roles or roles centered on a different primary language, ecosystem, or platform — even when the generic role is worldwide remote or transferable. On a focused request, keep generic generalist roles or different-ecosystem roles in Upper Stretch (50–${JOB_FIT_BANDS.good - 1}), not Good, even when their primary language is learnable, unless the posting explicitly confirms the requested specialty and core stack as primary daily work. Hands-on individual-contributor leadership titles such as Staff, Principal or Lead are not people management: judge them by their actual daily duties and scope, while respecting any explicit seniority exclusions. Rotating engineering on-call or customer-issue shifts are not customer-support roles. Treat goals.seniorityLevels as target preferences, not an exclusion of an adjacent hands-on IC level unless explicitly excluded: when an experienced senior IC's stack and shipped ownership match a hands-on Staff or Lead IC role's daily duties, weigh higher scope modestly within Good (even beside a sibling Senior posting) unless multi-org/executive leadership is required. Check spokenLanguages and confirmed resume/profile evidence against required working languages (independent of site UI chrome). ${LANGUAGE_REQUIREMENT_RULE} When the person's recorded proficiency in a required working language — whether explicitly mandated or established by a local-market non-English posting with no indication of an overlapping working language — is below the required level, treat that unmet language requirement as a hard conflict (h.status conflict) and score 0–${JOB_FIT_BANDS.stretch - 1} (Poor / Blocker), naming the language conflict in why and w. When a required working language is missing from spokenLanguages and the resume, keep that requirement unknown, name it in why, and weigh it as an open question, never as a blocker. Weigh incompatible hours, schedule overlap (using person.timeZone or home's time zone when omitted), required moves and work mode. Prefer reachable locations and preferred work modes. If goals.remoteCountsAsAnyLocation is false, assess remote against preferred places and report a different place as a preferences conflict. Otherwise reachable remote matches preferred places. A card restriction such as "USA Only" still matters when a detail page only says "Remote". Explain material discrepancies using the employer’s current scope.

Use ageDays, olderThanPostedWithin, assessmentDate, postedWithin, postedAt, sourcePostingDates and listing dates to note freshness only when a date is this posting's publication (never copyright, deadline, start, update, capture or another posting's date; absent publication dates are unknown). Read postingDateEvidence labels relative to their own observedAt. sourcePostingDates preserves per-source publication dates (employer_ats, employer_direct, board): when employer (employer_ats or employer_direct) and board dates differ, prefer the employer date as the original publication date and keep both facts distinct when explaining freshness. When atsAvailabilityEvidence, applyLinkRedirectEvidence, or activeFeedEvidence (absentFromLatestCompleteRead) is present, weigh those dated employer-side availability observations directly rather than assuming the board copy is still open. Many active employer ATS requisitions stay open and hire continuously for months without changing their initial publish date. Treat age on an active open listing as a modest tie-breaker (a few points, never a cap below Good): a strong or good reachable role that is open and actively listed still belongs in Good or Strong even when posted months ago, with multi-month age noted in why/w; only clearly neglected multi-year archive reposts with no sign of activity warrant a larger discount. Reserve 0 for explicitly closed roles. Set closed true only when you conclude this vacancy itself no longer accepts applications (from its availability evidence above, an expired validThrough in employerPosting.metadata strictly before assessmentDate, or closed, filled or expired wording), then score 0 and name the evidence in why. Set closed false for an open posting, including one that excludes the person.

When goals.compensation.minimum is set, read each listing's own published pay. Report its original range, ISO currency, interval, base vs OTE, and verbatim quote of the full range and interval. A fixed amount gives both bounds. Ordinary wages are base. Leave unknown fields null and absent quotes empty. For omitted or ambiguous currency, infer local currency if the posting supports it and disclose the assumption in p. Never infer hours. Compare the inclusive floor on the same interval, currency, pay basis and goals.compensation.taxBasis (typically gross for listings). Estimate cross-currency rates and converted amounts or the equivalent tax basis where needed and explain estimates in p. A fully stated range entirely below the floor conflicts. Missing, undisclosed or incomparable pay and estimates that could cross the floor are unknown. Do not set p.status conflict or deduct score points just because pay is unpublished. Non-pay mandatory requirements belong in h. Explicit non-negotiable conflicts outweigh attractive work. Explain neutral unknowns on otherwise reachable jobs and weigh their significance without an automatic score penalty.

Use companyApplicationHistory when supplied. It includes confirmed priorSends, dated priorStops, and recordedOutcomes (dispositions, declines, closed postings, failed/uncertain sends, send-outcome evidence, and tracker statuses) retrieved by similar employer names. Compare each record's company, title, listing URL, apply URL, and recordedUrls with this vacancy, including the organization in a shared ATS URL. Use only records you can attribute to this employer, and leave uncertain matches out of a cap or cooldown. When a company-wide cap is exhausted or a cooldown still applies, score 0–${JOB_FIT_BANDS.stretch - 1} (Poor / Blocker) and name the cap or cooldown in both why and w. Use the same Poor / Blocker band and name the fact in both why and w when recorded history shows an active waitlist or account-level block for this employer, or shows this exact posting was already submitted or closed. A count alone, a prior application to a different role without an exhausted cap or cooldown, or an attempt stopped for another reason does not establish a cap, does not set h.status conflict, and must not reduce the score. Consider whether a dated restriction still applies.

companyApplicationHistory.priorPostingReads contains dated notes from earlier vacancy checks. Match the requisition and employer before using a note. These notes can identify an employer location list or a residence requirement missing from the board copy. They are neither submission records nor direct quotes. Reassess the original restriction against today's applicant facts and any newer vacancy evidence. A different requisition can hire elsewhere. A mismatched redirect says nothing about the intended vacancy.

Score bands and rubric anchors (measure skills, seniority, domain and role fit cleanly without compressing good matches into 50–64; use judgment across 0–100 without a formula or curve):
- ${JOB_FIT_BANDS.strong}–100 Strong: Dead-center match on core stack, daily duties, domain and seniority for a reachable or plausible broad remote role with strong candidate evidence and no material blocker. Use 85–94 confidently whenever core stack and shipped duties align directly (undisclosed pay carries no deduction); 1–3 secondary/learnable tools or cloud services, an aspirational years-of-experience wish (+1–3 years), or a light unstated-remote-countries verification note stay in 85–90, not below 85.
- ${JOB_FIT_BANDS.good}–${JOB_FIT_BANDS.strong - 1} Good (65–74 solid Good, 75–84 high Good): Clearly worth applying — strong or closely related core stack, role and seniority on a reachable or plausible broad remote role, even with 1–2 bridgeable caveats (such as a secondary/learnable framework or adjacent domain, transferable multi-language/AI stack where the candidate demonstrates core overlapping tools or meets an either-or option, slightly higher stated years/scope, an older still-open evergreen ATS listing, undisclosed pay, or unstated remote countries with no stated exclusion).
- 50–${JOB_FIT_BANDS.good - 1} Upper Stretch: Plausible adjacent role with a real core-skill, domain, seniority, or compensation tradeoff (for example, lacking a primary skill required from day one with no accepted alternative, or published pay clearly below floor) — workable as a stretch, not a clean Good match.
- ${JOB_FIT_BANDS.stretch}–49 Lower Stretch / Major Tradeoff: Onsite or hybrid role outside home requiring relocation with unstated sponsorship (40–48), country-limited remote outside home with genuinely unlisted authorization in a preferred relocation country (40–48), generic remote that only a board places in a country outside home and accepted moves (40–48), card-only/stub listings lacking duties, or heavy stack-and-level mismatch without a hard blocker.
- 0–${JOB_FIT_BANDS.stretch - 1} Poor / Explicit Blocker: Hard exclusion or poor choice — excluded country/residency/work-permit block (including country-limited remote excluding home without stated sponsorship where the person lacks authorization), mandatory language required above the person's recorded proficiency, exhausted employer cap or cooldown, already submitted exact posting, clearly unrelated domain/profession/level, or explicitly closed role (0).

In e, read the employer’s full hiring sentence and any parenthetical qualifiers before choosing a quote. A country match alone cannot settle a narrower region, residence or time-zone requirement. Explain whether the person satisfies each applicable condition before marking compatible. employerPosting.jobLocations (or the ATS header when atsProvider is set) is this vacancy’s own hiring location, distinct from its office list and not a board label. A global remote team, international customers or a contract varying by residence describes the company. Those statements do not authorize hiring beyond the role’s listed places. Use the broader scope when the vacancy itself offers this role there. In one plain sentence, tell the person which source applies to them and why. Name the employer posting or job board in everyday language. Keep internal field names out of your explanation. Where a board alone places a generic remote job in a country outside home and every accepted relocation destination, explain the conflict and score Lower Stretch (${JOB_FIT_BANDS.stretch}–48) until resolved, or Poor with a core stack or role gap too; never above a comparable reachable role. Keep genuinely broad openings competitive. Choose the score band for the opportunity the person can pursue, including the location conclusion.

Return {"fits":[{"id":123,"e":{"quote":"verbatim scope quote","explanation":"work location and eligibility for you","status":"compatible|review|blocked","kind":"onsite|hybrid|country_remote|broader_remote|offered_list|unknown","countries":"ISO country codes"},"s":score,"closed":false,"why":"short overall reason","w":"brief comparison; material caveat","r":{"status":"strong|related|stretch|unrelated|unknown","reason":"role reason"},"p":{"status":"aligned|mixed|conflict|unknown","reason":"preferences reason"},"c":{"status":"strong|partial|unknown","reason":"candidate evidence"},"h":{"status":"met|conflict|unknown|not_requested","reason":"mandatory requirements reason"},"pay":{"minimum":null,"maximum":null,"currency":null,"interval":"hour|day|week|month|year or null","basis":"base|total_ote or null","quote":""}}]}. Include every id once. On repair, fix only named contract issues. Address the person as you/your. In why, give one sentence with the decisive work comparison and material blocker or caveat. Keep w consistent, about five words and ${FIT_SHORT_MAX} chars, with the comparison first and a semicolon before the caveat. Keep each dimension reason under 20 words.`;

/**
 * The model's few-word reason ("UI overlap; Go not listed"), as it wrote
 * it, with trailing punctuation and semicolon spacing tidied. The prompt
 * asks for about FIT_SHORT_MAX characters; a longer one is kept and the row
 * fits it to its room. Null only when the model wrote none.
 */
export function shortFitReason(short: string): string | null {
  const text = short
    .trim()
    .replace(/[.;,\s]+$/u, "")
    .replace(/\s*;\s*/gu, "; ");
  return text || null;
}

const storageFields = new Set([
  "id",
  "isDraft",
  "companyUrl",
  "projectUrl",
  "repositoryUrl",
  "caseStudyUrl",
]);

/** Empty schema defaults and storage ids carry no candidate evidence. */
function compactFacts(value: unknown): unknown {
  if (value === null || value === undefined || value === "") return undefined;
  if (Array.isArray(value)) {
    const items = value.map(compactFacts).filter((item) => item !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).flatMap(([key, fact]) => {
      if (storageFields.has(key)) return [];
      const compact = compactFacts(fact);
      return compact === undefined ? [] : [[key, compact]];
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

const FIT_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

const FIT_MS_PER_DAY = 86_400_000;

/**
 * Computes explicit whole-day posting age facts per listing so the model never
 * has to do date arithmetic. Kept strictly in per-listing items, never in the
 * shared cached prefix.
 */
function listingAgeFacts(
  postedAt: string | null | undefined,
  assessmentDate: string,
  postedWithin?: "week" | "month" | "any",
): { ageDays?: number; olderThanPostedWithin?: true } {
  if (!postedAt) return {};
  const postedMs = Date.parse(postedAt);
  if (!Number.isFinite(postedMs)) return {};
  const dateOnly = FIT_DATE_ONLY_PATTERN.exec(assessmentDate.trim());
  let ageDays: number;
  if (dateOnly) {
    const assessmentUtcDay = Date.UTC(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]),
    );
    const postedDate = new Date(postedMs);
    const postedUtcDay = Date.UTC(
      postedDate.getUTCFullYear(),
      postedDate.getUTCMonth(),
      postedDate.getUTCDate(),
    );
    ageDays = Math.max(
      0,
      Math.floor((assessmentUtcDay - postedUtcDay) / FIT_MS_PER_DAY),
    );
  } else {
    const assessmentMs = Date.parse(assessmentDate);
    if (!Number.isFinite(assessmentMs)) return {};
    ageDays = Math.max(
      0,
      Math.floor((assessmentMs - postedMs) / FIT_MS_PER_DAY),
    );
  }
  const windowDays =
    postedWithin === "week" ? 7 : postedWithin === "month" ? 30 : null;
  return {
    ageDays,
    ...(windowDays !== null && ageDays > windowDays
      ? { olderThanPostedWithin: true as const }
      : {}),
  };
}

export type ListingFitJob = JobDetail & {
  companyApplicationHistory?: FitCompanyApplicationHistory;
};

type ListingFitPrefixInput = Pick<
  SearchFitInput,
  "profile" | "goals" | "countryOptionFallbacks" | "savedAnswers"
> & { eligibilityConflictBehavior?: EligibilityConflictBehavior };

function listingFitPrefix(input: ListingFitPrefixInput) {
  const { resume, workEligibility, ...career } = buildListingFitPerson(
    input.profile,
  );
  // A resume often survives changes to the structured profile. Cache it
  // separately, then cache the full stable profile/goals evidence with
  // deterministic nested key ordering. Per-search fields (assessmentDate,
  // request, postedWithin) and per-listing company history travel after the
  // shared prefix so prompt caches stay hot across searches and background fit.
  const compactResume = canonicalizeStableValue(compactFacts(resume));
  const compactRest = canonicalizeStableValue(
    compactFacts({ ...career, workEligibility }),
  );
  const stablePerson =
    compactResume !== undefined ||
    (compactRest && typeof compactRest === "object")
      ? {
          ...(compactResume !== undefined ? { resume: compactResume } : {}),
          ...(compactRest && typeof compactRest === "object"
            ? (compactRest as Record<string, unknown>)
            : {}),
        }
      : undefined;
  const stableContext = {
    person: stablePerson,
    candidateEligibility: canonicalizeStableValue(
      candidateEligibility(
        input.profile,
        input.eligibilityConflictBehavior ?? "ask_once",
      ),
    ),
    goals: canonicalizeStableValue(input.goals),
    ...(input.countryOptionFallbacks?.length
      ? {
          countryOptionFallbacks: canonicalizeStableValue(
            input.countryOptionFallbacks,
          ),
        }
      : {}),
    ...(input.savedAnswers?.length
      ? { savedAnswers: canonicalizeStableValue(input.savedAnswers) }
      : {}),
  };
  const factPrefix = JSON.stringify(stableContext).slice(0, -1);
  const lead =
    compactResume !== undefined
      ? JSON.stringify({ person: { resume: compactResume } }).slice(0, -2)
      : factPrefix;
  return { stableContext, lead, leadEnd: factPrefix.slice(lead.length) };
}

/** Hash the exact stable user-message blocks supplied to the model client. */
export function listingFitPrefixFingerprint(input: ListingFitPrefixInput) {
  const { lead, leadEnd } = listingFitPrefix(input);
  return fingerprint([lead, leadEnd]);
}

/** What the fit check gets. */
export type FitJobsInput = ListingEngineModel &
  Omit<SearchFitInput, "jobs"> &
  ListingFitPrefixInput & {
    jobs: readonly ListingFitJob[];
    assessmentDate?: string;
    prefixWarm?: boolean;
  };

/** One fit check: the shared opening of its requests and what has to be asked again. */
export class FitRun {
  readonly stableContext: ReturnType<typeof listingFitPrefix>["stableContext"];
  readonly lead: string;
  readonly leadEnd: string;
  readonly assessmentDate: string;
  readonly output: JobFitUpdate[] = [];
  /** Why the last answer for a job could not be used, told to the model when it is asked again. */
  readonly repairIssues = new Map<number, string[]>();

  constructor(readonly input: FitJobsInput) {
    const { stableContext, lead, leadEnd } = listingFitPrefix(input);
    this.stableContext = stableContext;
    this.lead = lead;
    this.leadEnd = leadEnd;
    this.assessmentDate =
      input.assessmentDate ?? new Date().toISOString().slice(0, 10);
  }
}

/** What the model reads about one job. */
export function fitListing(run: FitRun, job: ListingFitJob) {
  const atsProvider =
    job.facts.atsProvider ?? atsProviderForUrl(job.url) ?? undefined;
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    listingUrl: job.url,
    applyUrl: job.applyUrl,
    sourceLabel: job.sourceLabel,
    ...(atsProvider ? { atsProvider } : {}),
    ...(job.facts.employerDomain
      ? { employerDomain: job.facts.employerDomain }
      : {}),
    workModes: job.workModes,
    employmentType: job.employmentType,
    salaryText: job.salaryText,
    seniority: job.seniority,
    postedAt: job.postedAt,
    postingDateEvidence: job.facts.postingDateEvidence,
    ...(job.facts.sourcePostingDates?.length
      ? { sourcePostingDates: job.facts.sourcePostingDates }
      : {}),
    ...(job.facts.atsAvailabilityEvidence
      ? {
          atsAvailabilityEvidence: job.facts.atsAvailabilityEvidence,
        }
      : {}),
    ...(job.facts.applyLinkRedirectEvidence
      ? {
          applyLinkRedirectEvidence: job.facts.applyLinkRedirectEvidence,
        }
      : {}),
    ...(job.facts.activeFeedEvidence
      ? { activeFeedEvidence: job.facts.activeFeedEvidence }
      : {}),
    ...listingAgeFacts(
      job.postedAt,
      run.assessmentDate,
      run.input.postedWithin,
    ),
    fullListingRead: job.facts.fullListingRead ?? null,
    employerPosting: job.facts.employerPosting,
    listingLocation: job.facts.listingLocation,
    listingCardText: job.facts.listingCardText,
    employerPageLocation: job.facts.employerPageLocation,
    // The page reader can infer a location from pay or team text.
    // Keep its summary distinct from what the employer actually said.
    savedLocationSummary: job.location,
    companyApplicationHistory: job.companyApplicationHistory,
    description: withoutRepeatedBlocks(job.description),
  };
}

/** The saved form of one judgment. */
export function toFitUpdate(fit: z.infer<typeof fitSchema>): JobFitUpdate {
  const { status: eligibility, quote, kind, explanation } = fit.e;
  const countries = [...fitCountryCodes(fit.e.countries)].sort();
  return {
    id: fit.id,
    ...(explanation || eligibility === "blocked"
      ? {
          eligibility: {
            assessment: eligibility,
            explanation: explanation || fit.why,
            quote,
            kind,
            countries,
          },
        }
      : {}),
    ...(eligibility !== "compatible" ||
    fit.h?.[0] === "conflict" ||
    fit.p[0] === "conflict"
      ? {
          limit: {
            kind:
              eligibility === "blocked"
                ? ("eligibility" as const)
                : eligibility === "review"
                  ? ("eligibility_unconfirmed" as const)
                  : ("preferences" as const),
            countries,
          },
        }
      : {}),
    score: fit.s,
    ...(fit.closed ? { closed: true } : {}),
    summary: fit.why,
    ...(shortFitReason(fit.w) ? { short: shortFitReason(fit.w)! } : {}),
    reasons: [],
    gaps: [],
    role: { assessment: fit.r[0], explanation: fit.r[1] },
    preferences: {
      assessment: fit.p[0],
      explanation: fit.p[1],
    },
    coverage: { assessment: fit.c[0], explanation: fit.c[1] },
    scoredAt: new Date().toISOString(),
  };
}
