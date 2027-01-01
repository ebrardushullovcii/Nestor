import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import type { ResumeDraftSourceRef, CandidateProfile } from "@nestor/contracts";
import {
  safeSnippet,
  createSourceRef,
} from "../editing/resume-workspace-primitives";

// Imported resume text can be much longer than the first source-ref preview.
// Keep every word-packed ref so downstream evidence panels can locate later
// facts as well as the first page. Chunking changes presentation, not coverage.
const RESUME_EVIDENCE_SNIPPET_LENGTH = 220;

function splitEvidenceText(value: string): string[] {
  const chunks: string[] = [];

  for (const line of value.split(/\r?\n+/)) {
    let current = "";
    for (const token of line.trim().split(/\s+/).filter(Boolean)) {
      let remaining = token;
      while (remaining.length > RESUME_EVIDENCE_SNIPPET_LENGTH) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        chunks.push(remaining.slice(0, RESUME_EVIDENCE_SNIPPET_LENGTH));
        remaining = remaining.slice(RESUME_EVIDENCE_SNIPPET_LENGTH);
      }

      if (!remaining) {
        continue;
      }
      const candidate = current ? `${current} ${remaining}` : remaining;
      if (candidate.length > RESUME_EVIDENCE_SNIPPET_LENGTH) {
        chunks.push(current);
        current = remaining;
      } else {
        current = candidate;
      }
    }
    if (current) {
      chunks.push(current);
    }
  }

  return uniqueStrings(chunks);
}

export function buildSourceRefs(
  sourceKind: ResumeDraftSourceRef["sourceKind"],
  sourceId: string,
  values: readonly (string | null | undefined)[],
): ResumeDraftSourceRef[] {
  return uniqueStrings(
    values.flatMap((value) => (value ? splitEvidenceText(value) : [])),
  ).flatMap((snippet) => {
    const boundedSnippet = safeSnippet(snippet);
    return boundedSnippet
      ? [createSourceRef(sourceKind, sourceId, boundedSnippet)]
      : [];
  });
}

export function buildProfileSummarySourceRefs(
  profile: CandidateProfile | undefined,
): ResumeDraftSourceRef[] {
  if (!profile) {
    return [];
  }

  return buildSourceRefs("profile", `profile:${profile.id}:summary`, [
    profile.headline,
    profile.summary,
    profile.professionalSummary.shortValueProposition,
    profile.professionalSummary.fullSummary,
    ...profile.professionalSummary.careerThemes,
    profile.professionalSummary.leadershipSummary,
    profile.professionalSummary.domainFocusSummary,
    ...profile.professionalSummary.strengths,
    profile.narrative.professionalStory,
    profile.narrative.nextChapterSummary,
    profile.narrative.careerTransitionSummary,
    ...profile.narrative.differentiators,
    ...profile.experiences.flatMap((experience) => [
      experience.summary,
      ...experience.achievements,
    ]),
    ...profile.projects.flatMap((project) => [
      project.summary,
      project.outcome,
    ]),
  ]);
}

export function buildProfileSkillSourceRefs(
  profile: CandidateProfile | undefined,
): Map<string, ResumeDraftSourceRef[]> {
  if (!profile) {
    return new Map();
  }

  const skills = uniqueStrings([
    ...profile.skills,
    ...profile.skillGroups.coreSkills,
    ...profile.skillGroups.tools,
    ...profile.skillGroups.languagesAndFrameworks,
    ...profile.skillGroups.softSkills,
    ...profile.skillGroups.highlightedSkills,
    ...profile.experiences.flatMap((experience) => experience.skills),
    ...profile.projects.flatMap((project) => project.skills),
  ]);
  return new Map(
    skills.map((skill) => [
      skill.toLowerCase(),
      buildSourceRefs("profile", `profile:${profile.id}:skills`, [skill]),
    ]),
  );
}
