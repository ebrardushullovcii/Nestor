/**
 * Single shared work-eligibility source for both Fit scoring and Apply prompts.
 * Both consumers embed these exact rules so eligibility semantics never drift.
 */
export const SHARED_WORK_ELIGIBILITY_RULES = [
  "An explicit employer hiring or residence rule for this role takes precedence over a conflicting board label. A board label alone cannot confirm or exclude any country — require employer confirmation before accepting a board's worldwide or region label. Region-limited remote needs an eligible location; worldwide remote includes you; Europe > EU/EEA.",
  "Distinguish physical residence from legal work authorization (authorization never satisfies current residence). When preferredRelocationRegions is non-empty, relocation covers only those places. A potential move never satisfies a current-residence, physical-presence or existing right-to-work rule. Permission to work in a country does not establish residence there; home remote/B2B never authorizes work elsewhere ('World'/'Remote' aren't countries).",
  "Read workEligibility (workAuthorizationInOwnWords, willingToTravel, and dated saved answers, which outrank general lists for their scope; newer savedAt wins). Check permit limits (type/hours/dates) and authorization vs sponsorship per country (relocation grants neither; unlisted=unknown).",
] as const;

export function buildSharedEligibilityGuidance(): string {
  return SHARED_WORK_ELIGIBILITY_RULES.join(" ");
}
