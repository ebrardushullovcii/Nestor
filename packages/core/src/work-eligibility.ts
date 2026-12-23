/** Shared interpretation of the person's facts across discovery, Fit and Apply. */
export const SHARED_WORK_ELIGIBILITY_RULES = [
  "Start with where this role lets the person physically work. An explicit employer hiring or residence rule for this role takes precedence over a conflicting board label. Read the employer's title (e.g. 'US Remote' means work from the US), employer ATS location header, hiring list even without 'only', residence terms and required onsite visits together. Do not dismiss an employer ATS header as a board label or let broader body boilerplate copied across sibling requisitions override a narrower requisition title or ATS location. Generic remote prose, global teams and travel do not broaden them. What does broaden them is the vacancy saying where this role itself can be done, such as 'Remote, Worldwide' in its title, 'Global Remote' in its location line, or 'this role is remote within EMEA' or within a time-zone band. Hiring systems often need one city or country per posting, so one filed place beside such an offer is not a limit unless the employer says candidates must live there, work there or hold that country's permit. A list of several eligible countries is a limit: it leaves out every country it does not name, even under a heading such as 'Europe' or 'Worldwide'. A board label alone cannot confirm or exclude any country. If scope is unverified or evidence still conflicts, name the uncertainty and what needs confirming.",
  "A saved location can be inferred from a listing. Check what the employer actually says about this vacancy before attributing a restriction to them. Where most employees live, regional pay tables and benefits can raise doubts but cannot establish a hiring boundary. When the employer says only 'Remote', the permitted countries are unconfirmed. Explain any conflicting evidence without claiming either worldwide access or a definite exclusion.",
  "Distinguish physical residence from legal work authorization (authorization never satisfies current residence). Compare required work locations with home first. Count a future move only when the person is willing to relocate. When preferredRelocationRegions is non-empty, relocation covers only those places. A move cannot satisfy residence required now or grant work permission. Check willingToTravel for trips separately from relocation and required recurring onsite attendance. Travel alone proves neither.",
  "Check authorization and sponsorship separately for each arrangement. Legal permission and no need for sponsorship do not establish where the person lives or will move. Respect permit limits (type, hours, dates), workAuthorizationInOwnWords and dated saved answers over general lists within their scope (newer savedAt wins). Unlisted permission is unknown. Read remoteEligible as ability to work remotely from home, never as worldwide hiring permission.",
  "Counting remote jobs as any location affects preferred places only. It never overrides a country restriction. Keep genuine worldwide or regional remote work covering home and eligible B2B/contractor work competitive without speculating about unstated payroll arrangements.",
] as const;

/**
 * One rule for spoken-language requirements across Apply, Fit and listing
 * checks: a conflict is recorded proficiency below the requirement; a
 * language the person has not listed is unknown.
 */
export const LANGUAGE_REQUIREMENT_RULE =
  "A language conflict means the person's recorded proficiency in that language (spokenLanguages or a confirmed saved answer) is below the employer's required level. A required language the person has not listed has unknown proficiency, not a conflict: never decline, reject or score it as a blocker for that reason; Apply asks the person.";

export function buildSharedEligibilityGuidance(): string {
  return SHARED_WORK_ELIGIBILITY_RULES.join(" ");
}

/** Sample the saved zone on the assessment date and in both halves of its
 * year. These are clock facts only. Never substitute the device's zone for
 * an absent or free-form profile answer. */
export function candidateZoneOffsets(
  timeZone: string | null | undefined,
  assessmentDate = new Date().toISOString(),
): { candidateOffsetsAtUtcNoon?: Record<string, string> } {
  if (!timeZone?.trim()) return {};
  const instant = new Date(assessmentDate);
  if (!Number.isFinite(instant.getTime())) return {};
  const day = instant.toISOString().slice(0, 10);
  const year = day.slice(0, 4);
  try {
    const clock = new Intl.DateTimeFormat("en", {
      timeZone: timeZone.trim(),
      timeZoneName: "longOffset",
    });
    const offsets: Record<string, string> = {};
    for (const date of [day, year + "-01-15", year + "-07-15"]) {
      const offset = clock
        .formatToParts(new Date(date + "T12:00:00Z"))
        .find((part) => part.type === "timeZoneName");
      if (offset) offsets[date] = offset.value;
    }
    return { candidateOffsetsAtUtcNoon: offsets };
  } catch (error) {
    // The original timeZone text still goes to the model.
    if (error instanceof RangeError) return {};
    throw error;
  }
}
