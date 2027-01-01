import type { SavedJob } from "@nestor/contracts";
import { uniqueCaseInsensitive } from "../content/resume-tailoring-metadata";

/**
 * Shared all-modes writing craft context passed identically across Light,
 * Tailored, and Aggressive modes (ADR 0018 compliant — zero mode branching,
 * Aggressive's permitted stretches untouched). Also forwards any direct user
 * `Regenerate with note` instruction straight to the resume writer.
 */
export function buildAllModesResumeCraftContext(
  job: Pick<
    SavedJob,
    | "title"
    | "company"
    | "keySkills"
    | "responsibilities"
    | "minimumQualifications"
    | "department"
    | "team"
  >,
  rewriteNote?: string | null,
): {
  companyNotes: string[];
  domainVocabulary: string[];
  priorityThemes: string[];
} {
  const cleanNote = rewriteNote?.trim();
  const domainVocabulary = uniqueCaseInsensitive(job.keySkills ?? []);
  const roleLabel = job.title.trim() || "this role";
  const companyNotes: string[] = [];
  if (cleanNote) {
    companyNotes.push(`Direct instruction from the candidate: ${cleanNote}`);
  }
  const orgUnit = [job.department?.trim(), job.team?.trim()]
    .filter(Boolean)
    .join(" / ");
  if (orgUnit) {
    companyNotes.push(`Target group: ${orgUnit} at ${job.company}.`);
  }
  const priorityThemes: string[] = [];
  if (cleanNote) {
    priorityThemes.push(
      `Highest-priority candidate rewrite instruction: ${cleanNote}`,
    );
  }
  priorityThemes.push(
    `Choose the strongest accomplishments for ${roleLabel}. Open with the best evidence of doing the work this employer needs done. Let the lead bullets add detail about how the person did it.`,
    "Keep decisive qualifications and exact language proficiencies unambiguous, separate career-wide tenure from narrower tool or role durations, keep visible experience chronology consistent with the summary's years-of-experience claim (do not prune an earlier role leaving an unexplained multi-year gap after graduation while still claiming those years), use consistent implied-first-person English resume voice (no 'I' and no third-person '-s' verbs, with past tense for every ended role and every completed build or project with achieved metrics, and no internal review words like 'recorded' or 'proposed' in public text), preserve distinct prior achievements and hard numbers with natural grammar when tightening, and keep real metrics and scale figures strictly attached to the recorded actions and stack that produced them rather than newly proposed frameworks. Avoid overreaching a target-role headline on a career pivot unless the candidate's approved profile or selected mode framing supports it. Cut repetition before cutting evidence.",
    "Order core and additional skills with the posting's own technologies first, followed only by candidate skills relevant to this posting, with clean resume capitalization. Explain a proposed extension on the skill itself and on any prose line using it. Keep the work in each employer's own industry when demonstrating transferable skills.",
  );
  return {
    companyNotes,
    domainVocabulary,
    priorityThemes,
  };
}
