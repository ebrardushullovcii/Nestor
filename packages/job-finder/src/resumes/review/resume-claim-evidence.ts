import type {
  ResumeClaimAssessment,
  CandidateProfile,
} from "@nestor/contracts";
import type { ResumeGenerationEvidenceItem } from "@nestor/ai-providers";
import { tokenize } from "../../shared/job-finder-text-and-ids";

interface ResumeClaimCandidateEvidence {
  ref: ResumeClaimAssessment["evidenceRefs"][number];
  text: string;
  /**
   * Classifier scope for `classifyResumeClaimGrounding`. The canonical
   * classifier only reads `id` and `text`, but scope keeps the mapped items
   * honest about their candidate-evidence provenance.
   */
  classifierScope: ResumeGenerationEvidenceItem["scope"];
  profileRecordId: string | null;
}

export function splitCandidateEvidence(
  value: string,
  minimumTokenCount = 2,
): string[] {
  return value
    .split(/\r?\n|(?<=[.!?])\s+(?=[A-Z0-9])/u)
    .map((part) => part.trim())
    .filter((part) => tokenize(part).length >= minimumTokenCount);
}

export function buildResumeClaimEvidenceBank(
  profile: CandidateProfile | undefined,
): ResumeClaimCandidateEvidence[] {
  if (!profile) {
    return [];
  }

  const evidence: ResumeClaimCandidateEvidence[] = [];
  const add = createClaimEvidenceCollector(evidence);

  add("resume", profile.baseResume.id, profile.baseResume.textContent, {
    minimumTokenCount: 2,
    classifierScope: "import_evidence",
  });
  add("profile", "profile:summary", profile.summary);
  add("profile", "profile:headline", profile.headline);
  add("profile", "profile:current-location", profile.currentLocation);
  // The profile's own years-of-experience figure is candidate evidence the
  // aggressive relaxation rounds up from (10 evidenced years may be stated
  // as 11); without it the verifier could not recognize the rounded figure.
  add(
    "profile",
    "profile:years-experience",
    profile.yearsExperience !== null && profile.yearsExperience > 0
      ? `${profile.yearsExperience} years of professional experience`
      : null,
  );
  for (const [index, role] of profile.targetRoles.entries()) {
    add("profile", `profile:target-role:${index + 1}`, role, {
      minimumTokenCount: 1,
    });
  }
  for (const [index, location] of profile.locations.entries()) {
    add("profile", `profile:location:${index + 1}`, location, {
      minimumTokenCount: 1,
    });
  }
  add(
    "profile",
    "profile:professional-summary",
    profile.professionalSummary.fullSummary,
  );
  add(
    "profile",
    "profile:value-proposition",
    profile.professionalSummary.shortValueProposition,
  );
  const groupedSkills = [
    ...profile.skillGroups.coreSkills,
    ...profile.skillGroups.tools,
    ...profile.skillGroups.languagesAndFrameworks,
    ...profile.skillGroups.softSkills,
    ...profile.skillGroups.highlightedSkills,
  ];
  for (const [index, skill] of groupedSkills.entries()) {
    add("profile", `profile:grouped-skill:${index + 1}`, skill, {
      minimumTokenCount: 1,
    });
  }
  for (const [index, skill] of profile.skills.entries()) {
    add("profile", `profile:skill:${index + 1}`, skill, {
      minimumTokenCount: 1,
    });
  }
  appendProfileRecordEvidence(profile, add);

  return evidence;
}

function createClaimEvidenceCollector(
  evidence: ResumeClaimCandidateEvidence[],
) {
  return (
    sourceKind: ResumeClaimAssessment["evidenceRefs"][number]["sourceKind"],
    sourceId: string,
    value: string | null | undefined,
    {
      minimumTokenCount = 2,
      classifierScope = "profile",
      profileRecordId = null,
    }: {
      minimumTokenCount?: number;
      classifierScope?: ResumeGenerationEvidenceItem["scope"];
      profileRecordId?: string | null;
    } = {},
  ) => {
    if (!value?.trim()) {
      return;
    }
    for (const [index, text] of splitCandidateEvidence(
      value,
      minimumTokenCount,
    ).entries()) {
      evidence.push({
        text,
        classifierScope,
        profileRecordId,
        ref: {
          id: `claim_evidence_${sourceKind}_${sourceId}_${index + 1}`,
          sourceKind,
          sourceId,
          snippet: text,
        },
      });
    }
  };
}

function appendProfileRecordEvidence(
  profile: CandidateProfile,
  add: ReturnType<typeof createClaimEvidenceCollector>,
) {
  for (const experience of profile.experiences.filter(
    (record) => !record.isDraft,
  )) {
    add("profile", `experience:${experience.id}:summary`, experience.summary, {
      minimumTokenCount: 2,
      classifierScope: "experience",
      profileRecordId: experience.id,
    });
    for (const [index, skill] of experience.skills.entries()) {
      add("profile", `experience:${experience.id}:skill:${index + 1}`, skill, {
        minimumTokenCount: 1,
        classifierScope: "experience",
        profileRecordId: experience.id,
      });
    }
    for (const [index, achievement] of experience.achievements.entries()) {
      add(
        "profile",
        `experience:${experience.id}:achievement:${index + 1}`,
        achievement,
        {
          minimumTokenCount: 2,
          classifierScope: "experience",
          profileRecordId: experience.id,
        },
      );
    }
  }
  for (const project of profile.projects) {
    add("profile", `project:${project.id}:summary`, project.summary, {
      minimumTokenCount: 2,
      classifierScope: "project",
      profileRecordId: project.id,
    });
    add("profile", `project:${project.id}:outcome`, project.outcome, {
      minimumTokenCount: 2,
      classifierScope: "project",
      profileRecordId: project.id,
    });
    for (const [index, skill] of project.skills.entries()) {
      add("profile", `project:${project.id}:skill:${index + 1}`, skill, {
        minimumTokenCount: 1,
        classifierScope: "project",
        profileRecordId: project.id,
      });
    }
  }
  for (const proof of profile.proofBank) {
    add("proof", `proof:${proof.id}:claim`, proof.claim, {
      minimumTokenCount: 2,
      classifierScope: "proof",
      profileRecordId: proof.id,
    });
    add("proof", `proof:${proof.id}:metric`, proof.heroMetric, {
      minimumTokenCount: 2,
      classifierScope: "proof",
      profileRecordId: proof.id,
    });
    add("proof", `proof:${proof.id}:context`, proof.supportingContext, {
      minimumTokenCount: 2,
      classifierScope: "proof",
      profileRecordId: proof.id,
    });
  }
  for (const education of profile.education) {
    add("profile", `education:${education.id}:summary`, education.summary);
  }
  for (const language of profile.spokenLanguages) {
    add(
      "profile",
      `language:${language.id}`,
      [language.language, language.proficiency].filter(Boolean).join(" — "),
    );
  }
}
