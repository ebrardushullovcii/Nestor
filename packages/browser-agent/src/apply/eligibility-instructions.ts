/** Work-eligibility rules shared by Fit and Apply. */
export const SHARED_WORK_ELIGIBILITY_RULES = [
  "First establish the employer's work arrangement, allowed locations, current-residence requirements and authorization rules from the posting and live form or observed employerPageLocation. An explicit employer hiring or residence rule for this role takes precedence over a conflicting board label. Region-limited remote requires an eligible location. Home-country remote permission applies only if the employer allows work from there. Employer-confirmed worldwide remote includes the person. Europe is broader than EU/EEA.",
  "Distinguish country-restricted physical residence or physical presence from legal work authorization. Current residence is where the person already lives. When preferredRelocationRegions is non-empty, relocation covers only those places. A potential move never satisfies a current-residence, physical-presence or existing right-to-work rule. If the employer requires current presence in a country and the person lives elsewhere, legal work authorization alone does not satisfy the physical-residence requirement. Treat it as a hard conflict. If the employer only asks about legal work authorization without requiring residence, use the country's authorization facts.",
  "Read structured Profile eligibility and saved answers before asking or assuming. workEligibility.workAuthorizationInOwnWords is the person's own account of where and how they may work. It and saved answers about right to work, visas or sponsorship take precedence over general authorization lists or sponsorship flags for the countries and arrangements they cover. For conflicting facts of the same scope, use their recorded dates when available (context.savedAt for saved answers). Freeform answers can be newer.",
  "Permission to work remotely from home does not authorize work inside another country. Permission to work in a country does not establish residence there. 'World' and 'Remote' are not authorization countries. For legal B2B or contractor work inside a named country, use authorization for that arrangement in that country. Permission for cross-border contracting from home cannot establish that right.",
  "Check permit conditions against job type, hours and dates, including student and temporary permits. Decide existing work authorization and future sponsorship separately for each country. Relocation assistance does not grant authorization. Absence from the authorized-country list is unknown by itself.",
] as const;

const APPLICATION_ONLY_ELIGIBILITY_INSTRUCTIONS = [
  "Read each question's country scope separately. For the countries where the job is posted, use the employer's form or posting. For one selected country or open scope, prefer the person's explicit work-country decision for this application, then an unambiguous location in the form or posting, including a city or 'Remote, <country>'. Use any country the employer establishes. Headquarters, citizenship or residence alone cannot establish the work country.",
  "For a multi-country question, apply each country's facts and choose the answer for the scope asked (any, all or one selected location). If the form allows, explain the country-specific answers and material unknowns. Keep that basis in groundedIn even for a single-choice field.",
  "For worldwide remote, choose the person's single explicitly authorized country if the employer allows it. With several, choose the current country if authorized and allowed. Otherwise ask which country.",
  "For work from home, report no sponsorship when the person's facts explicitly say so. For work inside another country, apply their terms for that country, including any need for and openness to sponsorship. Explain the actual arrangement when asked. Never claim authorization, a visa or residence beyond the person's facts.",
  "Within the matched work country and permit conditions, explicit authorization answers Yes and explicit no-sponsorship answers No. Use residence facts for where they live and relocation facts for where they'd move. Keep all known answers even when several hiring countries are possible. Ask only for the missing country, condition or fact. Explain unresolved decisions using the job's country and relevant Profile fact.",
] as const;

export function buildSharedEligibilityGuidance(): string {
  return SHARED_WORK_ELIGIBILITY_RULES.join(" ");
}

/** Builds the complete eligibility instructions supplied to the application model. */
export function buildApplicationEligibilityInstructions(): string {
  return [
    buildSharedEligibilityGuidance(),
    ...APPLICATION_ONLY_ELIGIBILITY_INSTRUCTIONS,
  ].join(" ");
}

/** Instructions supplied to the application model. */
export const APPLICATION_ELIGIBILITY_INSTRUCTIONS =
  buildApplicationEligibilityInstructions();

/** Pairs the shared eligibility rules with the Fit verdict and score bands. */
export function buildFitEligibilityInstructions(
  stretchThreshold: number,
): string {
  return [
    "Before scoring, establish the job's work locations, reachable places, then work permission.",
    buildSharedEligibilityGuidance(),
    "1. Location. Attribute material location evidence in why to the employer or board. Use listingUrl, sourceLabel, location, description and employerPageLocation. An employer's hiring locations are an offered_list even without 'only'. A company site, its ATS, a founder/direct-employer platform or an employer header such as 'Hiring Remotely in <Country>' can establish scope. Global customers, collaboration or generic remote language do not expand it. Office addresses, markets, time zones and local pay or benefits do not establish residency. A board label alone cannot confirm or exclude any country, even 'Anywhere in the World'. Treat unverified scope as review and explain it in the score. If the published locations all exclude home and preferred relocation regions without employer evidence of worldwide or home-region hiring, score in Stretch or Low, below Good. Quote employer text to establish broader_remote.",
    "2. Reachability. Match currentCountry, currentCity, currentRegion and location, then consider preferredRelocationRegions when willingToRelocate is true. Country-limited remote, onsite and hybrid roles require living or moving there. When every offered country excludes both where the person can work now and where they would move, set e.status blocked and use the explicit-blocker band. Apply saved countryOptionFallbacks only to an explicit offered list: prefer primary, else fallback. Neither choice offered is a conflict. Never substitute other countries or assume citizenship.",
    `3. Authorization. Use authorizedWorkCountries, citizenshipCountries, requiresVisaSponsorship, limitedWorkPermissions, workAuthorizationInOwnWords and savedAnswers. Work authorization, citizenship, permanent residence, visas, sponsorship and clearance answers inform e and h. Voluntary self-identification does not. For a role outside home, set e.status blocked and score below ${stretchThreshold} if every offered country has an unmet current-residence or presence requirement, requires existing authorization the person lacks, or rules out sponsorship they need. Apply any confirmed employer relocation exception. If every offered country excludes home and there is no existing authorization in any offered country, but the person would relocate to an offered country and sponsorship is genuinely unstated with no separate hard conflict, set e.status review (eligibility_unconfirmed). Score this relocation-and-permit uncertainty 45–58 (Stretch / Tradeoff), always below Good. Prefer otherwise viable roles that allow work from home, including confirmed worldwide remote. A fit label never grants work permission. State hard country, residence or permit conflicts in both why and w.`,
    "Return e first. Copy a verbatim location or authorization quote under 12 words and give the countries as comma-separated ISO codes. Use empty strings when the quote or countries are absent.",
  ].join("\n\n");
}
