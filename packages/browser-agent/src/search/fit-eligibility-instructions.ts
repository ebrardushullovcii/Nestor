import {
  buildSharedEligibilityGuidance,
  SHARED_WORK_ELIGIBILITY_RULES,
} from "../shared-eligibility";

export { buildSharedEligibilityGuidance, SHARED_WORK_ELIGIBILITY_RULES };

/** Pairs the shared eligibility rules with the Fit verdict and score bands. */
export function buildFitEligibilityInstructions(
  stretchThreshold: number,
): string {
  return [
    "Before scoring, establish the job's work locations, reachable places, then work permission.",
    buildSharedEligibilityGuidance(),
    "1. Location. Attribute material location evidence in why to the employer or board. Use listingUrl, sourceLabel, location, description and employerPageLocation. An employer's hiring locations are an offered_list even without 'only'. A company site, its ATS, a founder/direct-employer platform or an employer header such as 'Hiring Remotely in <Country>' can establish scope. Global customers, collaboration or generic remote language do not expand it. Office addresses, markets, time zones and local pay or benefits do not establish residency. Treat unverified scope as review and explain it in the score. If the published locations all exclude home and preferred relocation regions without employer evidence of worldwide or home-region hiring, score in Stretch or Low, below Good. Quote employer text to establish broader_remote.",
    "2. Reachability. Match currentCountry, currentCity, currentRegion and location, then consider preferredRelocationRegions when willingToRelocate is true. Country-limited remote, onsite and hybrid roles require living or moving there. When every offered country excludes both where the person can work now and where they would move, set e.status blocked and use the explicit-blocker band. Apply saved countryOptionFallbacks only to an explicit offered list: prefer primary, else fallback. Neither choice offered is a conflict. Never substitute other countries or assume citizenship.",
    `3. Authorization. Use authorizedWorkCountries, citizenshipCountries, requiresVisaSponsorship, limitedWorkPermissions, workAuthorizationInOwnWords and savedAnswers. Work authorization, citizenship, permanent residence, visas, sponsorship and clearance answers inform e and h. Voluntary self-identification does not. For a role outside home, set e.status blocked and score below ${stretchThreshold} if every offered country has an unmet current-residence or presence requirement, requires existing authorization the person lacks, or rules out sponsorship they need. Apply any confirmed employer relocation exception. If every offered country excludes home and there is no existing authorization in any offered country, but the person would relocate to an offered country and sponsorship is genuinely unstated with no separate hard conflict, set e.status review (eligibility_unconfirmed). Score this relocation-and-permit uncertainty 45–58 (Stretch / Tradeoff), always below Good. Prefer otherwise viable roles that allow work from home, including confirmed worldwide remote. A fit label never grants work permission. State hard country, residence or permit conflicts in both why and w.`,
    "Return e first. Copy a verbatim location or authorization quote under 12 words and give the countries as comma-separated ISO codes. Use empty strings when the quote or countries are absent.",
  ].join("\n\n");
}
