import {
  resolveProofBankProvenance,
  toModelProofBankProvenance,
  type ModelProofBankProvenance,
} from "@nestor/contracts";
import type { CreateResumeDraftInput, TailorResumeInput } from "../shared";

import { normalizeNullableText } from "./resume-evidence-text";

export type ResumeGenerationInput = CreateResumeDraftInput | TailorResumeInput;

export type ResumeGenerationEvidenceScope =
  | "profile"
  | "experience"
  | "project"
  | "proof"
  | "import_evidence";

export interface ResumeGenerationEvidenceItem {
  id: string;
  text: string;
  scope: ResumeGenerationEvidenceScope;
  profileRecordId: string | null;
  provenance?: ModelProofBankProvenance;
}

// Years-of-experience figures the aggressive relaxation may round up by at
// most one: a bare number ("4", "3+") directly followed by "year"/"years".
// Every other number keeps requiring verbatim evidence in every mode.

// A metric may only count as a rounded-up years figure when it is a pure
// integer (never "15%", "$4", or "4k"), the claim itself states it as years
// of experience, the cited evidence carries exactly one year less, and the
// target listing states the rounded figure as its own years requirement.

function pushEvidenceItem(
  items: ResumeGenerationEvidenceItem[],
  seenIds: Set<string>,
  item: Omit<ResumeGenerationEvidenceItem, "text"> & { text: unknown },
): void {
  const text = normalizeNullableText(item.text);
  if (!text || seenIds.has(item.id)) {
    return;
  }

  seenIds.add(item.id);
  items.push({ ...item, text });
}

export function buildResumeGenerationEvidenceCatalog(
  input: ResumeGenerationInput,
): ResumeGenerationEvidenceItem[] {
  const items: ResumeGenerationEvidenceItem[] = [];
  const seenIds = new Set<string>();
  const addProfileEvidence = (id: string, text: unknown) => {
    pushEvidenceItem(items, seenIds, {
      id,
      text,
      scope: "profile",
      profileRecordId: null,
    });
  };

  addProfileEvidence("profile:headline", input.profile.headline);
  addProfileEvidence("profile:summary", input.profile.summary);
  addProfileEvidence(
    "profile:yearsExperience",
    input.profile.yearsExperience !== null && input.profile.yearsExperience > 0
      ? `Total professional experience across roles: ${input.profile.yearsExperience} years.`
      : null,
  );
  addProfileEvidence(
    "profile:professionalSummary:shortValueProposition",
    input.profile.professionalSummary.shortValueProposition,
  );
  addProfileEvidence(
    "profile:professionalSummary:fullSummary",
    input.profile.professionalSummary.fullSummary,
  );
  addProfileEvidence(
    "profile:professionalSummary:leadershipSummary",
    input.profile.professionalSummary.leadershipSummary,
  );
  addProfileEvidence(
    "profile:professionalSummary:domainFocusSummary",
    input.profile.professionalSummary.domainFocusSummary,
  );
  input.profile.professionalSummary.careerThemes.forEach((text, index) => {
    addProfileEvidence(
      `profile:professionalSummary:careerTheme:${index}`,
      text,
    );
  });
  input.profile.professionalSummary.strengths.forEach((text, index) => {
    addProfileEvidence(`profile:professionalSummary:strength:${index}`, text);
  });
  addProfileEvidence(
    "profile:narrative:professionalStory",
    input.profile.narrative.professionalStory,
  );
  addProfileEvidence(
    "profile:narrative:careerTransitionSummary",
    input.profile.narrative.careerTransitionSummary,
  );
  addProfileEvidence(
    "profile:narrative:nextChapterSummary",
    input.profile.narrative.nextChapterSummary,
  );
  input.profile.narrative.motivationThemes.forEach((text, index) => {
    addProfileEvidence(`profile:narrative:motivationTheme:${index}`, text);
  });
  input.profile.narrative.differentiators.forEach((text, index) => {
    addProfileEvidence(`profile:narrative:differentiator:${index}`, text);
  });
  addProfileEvidence(
    "profile:skills",
    input.profile.skills.length > 0 ? input.profile.skills.join(", ") : null,
  );
  for (const [group, skills] of [
    ["coreSkills", input.profile.skillGroups.coreSkills],
    ["tools", input.profile.skillGroups.tools],
    [
      "languagesAndFrameworks",
      input.profile.skillGroups.languagesAndFrameworks,
    ],
    ["softSkills", input.profile.skillGroups.softSkills],
    ["highlightedSkills", input.profile.skillGroups.highlightedSkills],
  ] as const) {
    addProfileEvidence(
      `profile:skillGroup:${group}`,
      skills.length > 0 ? skills.join(", ") : null,
    );
  }

  // These records also appear in the outline. Give the writer a precise
  // source to cite even when the selected resume leaves a qualification out.
  for (const record of input.profile.spokenLanguages) {
    addProfileEvidence(
      `language:${record.id}`,
      [record.language, record.proficiency, record.notes]
        .filter(Boolean)
        .join(" · "),
    );
  }
  for (const record of input.profile.education) {
    addProfileEvidence(
      `education:${record.id}`,
      [
        record.degree,
        record.fieldOfStudy,
        record.schoolName,
        record.startDate && `Start: ${record.startDate}`,
        record.endDate && `End: ${record.endDate}`,
        record.summary,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  for (const record of input.profile.certifications) {
    addProfileEvidence(
      `certification:${record.id}`,
      [
        record.name,
        record.issuer,
        record.issueDate && `Issued: ${record.issueDate}`,
        record.expiryDate && `Expires: ${record.expiryDate}`,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }

  input.profile.experiences.forEach((experience) => {
    pushEvidenceItem(items, seenIds, {
      id: `experience:${experience.id}:role`,
      text: [
        experience.title,
        experience.companyName,
        experience.employmentType,
        experience.startDate && `Start: ${experience.startDate}`,
        experience.endDate && `End: ${experience.endDate}`,
        experience.isCurrent && "Current role",
      ]
        .filter(Boolean)
        .join(" · "),
      scope: "experience",
      profileRecordId: experience.id,
    });
    // Give scope its own citation. Owning a delivery and managing the people
    // on it are separate facts even when the same person did both.
    for (const field of ["ownershipScope", "peopleManagementScope"] as const) {
      pushEvidenceItem(items, seenIds, {
        id: `experience:${experience.id}:${field}`,
        text: experience[field],
        scope: "experience",
        profileRecordId: experience.id,
      });
    }
    pushEvidenceItem(items, seenIds, {
      id: `experience:${experience.id}:summary`,
      text: experience.summary,
      scope: "experience",
      profileRecordId: experience.id,
    });
    experience.achievements.forEach((text, index) => {
      pushEvidenceItem(items, seenIds, {
        id: `experience:${experience.id}:achievement:${index}`,
        text,
        scope: "experience",
        profileRecordId: experience.id,
      });
    });
    pushEvidenceItem(items, seenIds, {
      id: `experience:${experience.id}:skills`,
      text: experience.skills.length > 0 ? experience.skills.join(", ") : null,
      scope: "experience",
      profileRecordId: experience.id,
    });
    pushEvidenceItem(items, seenIds, {
      id: `experience:${experience.id}:domainTags`,
      text:
        experience.domainTags.length > 0
          ? experience.domainTags.join(", ")
          : null,
      scope: "experience",
      profileRecordId: experience.id,
    });
  });

  input.profile.projects.forEach((project) => {
    pushEvidenceItem(items, seenIds, {
      id: `project:${project.id}:role`,
      text: project.role,
      scope: "project",
      profileRecordId: project.id,
    });
    pushEvidenceItem(items, seenIds, {
      id: `project:${project.id}:summary`,
      text: project.summary,
      scope: "project",
      profileRecordId: project.id,
    });
    pushEvidenceItem(items, seenIds, {
      id: `project:${project.id}:outcome`,
      text: project.outcome,
      scope: "project",
      profileRecordId: project.id,
    });
    pushEvidenceItem(items, seenIds, {
      id: `project:${project.id}:skills`,
      text: project.skills.length > 0 ? project.skills.join(", ") : null,
      scope: "project",
      profileRecordId: project.id,
    });
    pushEvidenceItem(items, seenIds, {
      id: `project:${project.id}:projectType`,
      text: project.projectType,
      scope: "project",
      profileRecordId: project.id,
    });
  });

  resolveProofBankProvenance(input.profile).forEach(
    ({ entry: proof, provenance }) => {
      const modelProvenance = toModelProofBankProvenance(provenance);
      for (const [field, text] of [
        ["claim", proof.claim],
        ["heroMetric", proof.heroMetric],
        ["supportingContext", proof.supportingContext],
      ] as const) {
        pushEvidenceItem(items, seenIds, {
          id: `proof:${proof.id}:${field}`,
          text,
          scope: "proof",
          profileRecordId: proof.id,
          provenance: modelProvenance,
        });
      }
    },
  );

  if ("evidence" in input && input.evidence) {
    for (const field of [
      "summary",
      "candidateSummary",
      "experience",
    ] as const) {
      input.evidence[field].forEach((text, index) => {
        pushEvidenceItem(items, seenIds, {
          id: `importEvidence:${field}:${index}`,
          text,
          scope: "import_evidence",
          profileRecordId: null,
        });
      });
    }
    for (const field of ["skills", "keywords"] as const) {
      pushEvidenceItem(items, seenIds, {
        id: `importEvidence:${field}`,
        text:
          input.evidence[field].length > 0
            ? input.evidence[field].join(", ")
            : null,
        scope: "import_evidence",
        profileRecordId: null,
      });
    }
  }

  if (input.resumeText?.trim()) {
    pushEvidenceItem(items, seenIds, {
      id: "baseResume:text",
      text: input.resumeText,
      scope: "import_evidence",
      profileRecordId: null,
    });
  }

  return items;
}
