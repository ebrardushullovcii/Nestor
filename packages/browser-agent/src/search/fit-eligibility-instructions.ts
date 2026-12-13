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
    "1. Location. Attribute material location evidence in why to the employer or board. Use title, listingUrl, sourceLabel, savedLocationSummary, listingLocation, listingCardText, description and employerPageLocation. A company site, its ATS, a founder/direct-employer platform or an employer header such as 'Hiring Remotely in <Country>' can establish scope. An explicit employer country list (even under a region header such as 'Remote EMEA') is an offered_list, never broader_remote. Office addresses, markets, time zones and local pay or benefits do not establish residency. Evaluate named geographic regions and stated time-zone bands independently against home and person.timeZone. Europe and EMEA include non-EU/EEA European countries unless narrowed. Quote employer text to establish broader_remote.",
    "2. Reachability. For country_remote, offered_list, onsite or hybrid, identify a physical work location the person can actually use, now or by a permitted move. If every employer option excludes home and accepted moves or requires unmet current residence or presence, set e.status blocked even with authorization and no sponsorship needed. Sponsorship or relocation assistance alone cannot resolve that. Apply saved countryOptionFallbacks only to an explicit offered list: prefer primary, else fallback. Neither choice offered is a conflict. Never substitute other countries or assume citizenship.",
    "3. Uncertainty. Treat unverified scope as review and note it in why/w. A board-only country outside home and accepted destinations plus generic remote prose or travel remains review, below Good (Stretch or Low), never compatible. The same applies to unresolved conflicting location evidence. Board-only visa or relocation tags cannot prove an exception. Conversely, for generic remote or plausible worldwide, compatible regional or time-zone scope without narrower evidence, keep otherwise Good or Strong work competitive. If only eligible countries or EOR/payroll are unstated, apply at most a light (3–6 point) discount and keep review when unverified. This leniency does not apply to narrow country restrictions excluding home.",
    `4. Permission. Work authorization, citizenship, permanent residence, visas, sponsorship and clearance answers inform e and h. Voluntary self-identification does not. Block when every reachable option requires existing authorization the person lacks or rules out sponsorship they need. For country-limited remote excluding home, also block if every reachable destination needs sponsorship or lacks authorization and the employer offers no solution. Apply confirmed exceptions only to the requirement they address. For a chosen destination with genuinely unlisted remote authorization, or onsite/hybrid relocation lacking existing authorization with sponsorship unstated, absent another blocker use review and score 40–48 (lower Stretch / Tradeoff). A fit label never grants work permission. For blocked roles score below ${stretchThreshold}. State hard country, residence or permit conflicts in both why and w.`,
    "Return e first. Copy a verbatim location or authorization quote under 12 words and give the countries as comma-separated ISO codes. Use empty strings when the quote or countries are absent. For a geographic block, quote the role-specific restriction from the title, employer posting or application. Do not use savedLocationSummary as an employer quote or a hiring boundary. When only a summary or board label names a country and the posting does not resolve the discrepancy, use review and explain the conflict in why.",
  ].join("\n\n");
}
