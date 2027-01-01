import {
  formatProofBankForModel,
  resolveProofBankProvenance,
  toModelProofBankProvenance,
  type AgentTaskValidationIssue,
  type CandidateProfile,
  type ProfileCopilotPatchGroup,
} from "@nestor/contracts";
import type { CreateResumeDraftInput } from "../shared";

function normalizeBulletText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.;:!]+$/, "");
}

/**
 * A split that gives the new card the old card's bullets while the old card
 * keeps them shows every bullet twice. A bullet belongs to exactly one card,
 * so a proposal that would put it on a new card and leave it on an existing
 * one goes back to the model to repair, naming the card to update.
 */
export function findBulletsOnTwoCards(
  profile: CandidateProfile,
  patchGroups: readonly ProfileCopilotPatchGroup[],
): AgentTaskValidationIssue[] {
  const issues: AgentTaskValidationIssue[] = [];
  patchGroups.forEach((group, groupIndex) => {
    const upserts = group.operations.flatMap((operation, operationIndex) =>
      operation.operation === "upsert_experience_record"
        ? [{ record: operation.record, operationIndex }]
        : [],
    );
    const existingIds = new Set(profile.experiences.map((entry) => entry.id));
    const newCards = upserts.filter(
      ({ record }) => !record.id || !existingIds.has(record.id),
    );
    if (newCards.length === 0) {
      return;
    }
    const removedIds = new Set(
      group.operations.flatMap((operation) =>
        operation.operation === "remove_experience_record"
          ? [operation.recordId]
          : [],
      ),
    );
    const keptCards = profile.experiences
      .filter((entry) => !removedIds.has(entry.id))
      .map((entry) => {
        const update = upserts.find(({ record }) => record.id === entry.id);
        const achievements = Array.isArray(update?.record.achievements)
          ? update.record.achievements
          : entry.achievements;
        const title = update?.record.title ?? entry.title;
        const companyName = update?.record.companyName ?? entry.companyName;
        return {
          id: entry.id,
          label: [title, companyName].filter(Boolean).join(" at "),
          bullets: new Set(achievements.map(normalizeBulletText)),
        };
      });
    for (const { record, operationIndex } of newCards) {
      for (const bullet of record.achievements ?? []) {
        const card = keptCards.find((candidate) =>
          candidate.bullets.has(normalizeBulletText(bullet)),
        );
        if (!card) {
          continue;
        }
        issues.push({
          code: "bullet_on_two_cards",
          message: `"${bullet}" would be on the new card and also stay on ${card.label} (${card.id}). A bullet belongs to exactly one card: in this same proposal, update ${card.id} with its achievements minus the bullets that move to the new card.`,
          path: [
            "patchGroups",
            groupIndex,
            "operations",
            operationIndex,
            "record",
            "achievements",
          ],
        });
      }
    }
  });
  return issues;
}

/**
 * The person as the resume writer needs them beside the evidence list: the
 * records it picks, orders and cites (ids, titles, employers, dates, scopes,
 * education, credentials, languages). Every fact it may write from is in
 * groundingEvidence by id; contact details, links, saved application answers
 * and file metadata are not resume material and stay out.
 */
export function withFormattedProofBank(profile: CandidateProfile) {
  return {
    ...profile,
    proofBank: formatProofBankForModel(profile),
  };
}

export function buildWriterProfileOutline(
  profile: CandidateProfile,
  baseResume:
    | { textContentEvidenceRef: string }
    | { textContent: string | null },
) {
  return {
    headline: profile.headline,
    currentLocation: profile.currentLocation,
    yearsExperience: profile.yearsExperience,
    targetRoles: profile.targetRoles,
    baseResume,
    experiences: profile.experiences.map((experience) => ({
      id: experience.id,
      title: experience.title,
      companyName: experience.companyName,
      employmentType: experience.employmentType,
      location: experience.location,
      workMode: experience.workMode,
      startDate: experience.startDate,
      endDate: experience.endDate,
      isCurrent: experience.isCurrent,
      isDraft: experience.isDraft,
      summaryEvidenceRef: experience.summary?.trim()
        ? `experience:${experience.id}:summary`
        : null,
      achievementCount: experience.achievements.length,
      peopleManagementScope: experience.peopleManagementScope,
      ownershipScope: experience.ownershipScope,
    })),
    projects: profile.projects.map((project) => ({
      id: project.id,
      name: project.name,
      role: project.role,
    })),
    ...(profile.proofBank.length > 0
      ? {
          proofBank: resolveProofBankProvenance(profile).map(
            ({ entry, provenance }) => ({
              id: entry.id,
              title: entry.title,
              provenance: toModelProofBankProvenance(provenance),
            }),
          ),
        }
      : {}),
    education: profile.education.map((education) => ({
      id: education.id,
      degree: education.degree,
      fieldOfStudy: education.fieldOfStudy,
      schoolName: education.schoolName,
      location: education.location,
      startDate: education.startDate,
      endDate: education.endDate,
      summary: education.summary,
      isDraft: education.isDraft,
    })),
    certifications: profile.certifications.map((certification) => ({
      id: certification.id,
      name: certification.name,
      issuer: certification.issuer,
      issueDate: certification.issueDate,
      expiryDate: certification.expiryDate,
      isDraft: certification.isDraft,
    })),
    spokenLanguages: profile.spokenLanguages.map((language) => ({
      id: language.id,
      language: language.language,
      proficiency: language.proficiency,
      ...(language.notes ? { notes: language.notes } : {}),
    })),
  };
}

// First-draft prose estimates leave reliable headroom for headings, fixed
// chrome, bullet wrapping, and keep-together page breaks across all templates
// and modes so Pass 1 lands cleanly inside targetPageCount without a 2nd pass.
const RESUME_PROSE_WORDS_BY_PAGE_TARGET = {
  comfortable: { 1: 210, 2: 290 },
  balanced: { 1: 250, 2: 320 },
  compact: { 1: 300, 2: 370 },
} as const;

const RESUME_LINES_PER_PAGE_BY_DENSITY = {
  comfortable: 38,
  balanced: 44,
  compact: 50,
} as const;

const RESUME_MAX_SKILLS_BY_DENSITY = {
  comfortable: { 1: 12, 2: 14 },
  balanced: { 1: 14, 2: 16 },
  compact: { 1: 16, 2: 18 },
} as const;

export function resumeLengthBudget(input: {
  targetPageCount: number;
  density: keyof typeof RESUME_PROSE_WORDS_BY_PAGE_TARGET | undefined;
}) {
  const pages = input.targetPageCount >= 2 ? 2 : 1;
  const density = input.density ?? "balanced";
  const words = RESUME_PROSE_WORDS_BY_PAGE_TARGET[density][pages];
  const linesPerPage = RESUME_LINES_PER_PAGE_BY_DENSITY[density];
  return {
    targetPageCount: pages,
    approximateWords: words,
    approximateBullets: Math.round(words / 22),
    approximateLinesPerPage: linesPerPage,
    approximateTotalLines: pages * linesPerPage,
    ...(pages === 2
      ? { firstDraftTargetLines: Math.floor(pages * linesPerPage * 0.78) }
      : {}),
    targetSummaryWords: { min: 38, max: 62, maxRenderedLines: 4 },
    targetBulletWords: { min: 14, max: 20, maxRenderedLines: 2 },
    approximateMaxSkills: RESUME_MAX_SKILLS_BY_DENSITY[density][pages],
    approximateBulletsPerRole:
      pages === 2
        ? "2-3 for the 2 most relevant recent roles, 1-2 for earlier roles, 0-1 per project (hide or tighten lower-priority projects that would push past 2 pages)"
        : "2-3 for recent primary roles, 1-2 for earlier roles",
  };
}

/**
 * Display fields for translation, with a field whose text is exactly one
 * evidence item's text sent as a reference to it instead of a second copy.
 */
export function referenceLanguageFields(
  fields: readonly { id: string; text: string }[] | undefined,
  evidence: readonly { id: string; text: string }[],
) {
  if (!fields) return undefined;
  const evidenceIdByText = new Map<string, string>();
  for (const item of evidence)
    if (!evidenceIdByText.has(item.text))
      evidenceIdByText.set(item.text, item.id);
  const referenced: Array<{ id: string; evidenceRef: string }> = [];
  const literal: Array<{ id: string; text: string }> = [];
  for (const field of fields) {
    const evidenceRef =
      field.text.length >= 40 ? evidenceIdByText.get(field.text) : undefined;
    if (evidenceRef) referenced.push({ id: field.id, evidenceRef });
    else literal.push(field);
  }
  // The base render can rank fields differently per job. Translation targets
  // are addressed by ID, so the prompt can keep a stable order.
  return [
    ...referenced.sort(compareLanguageFieldIds),
    ...literal.sort(compareLanguageFieldIds),
  ];
}

function compareLanguageFieldIds(a: { id: string }, b: { id: string }) {
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

function languageFieldChanges(
  opening: CreateResumeDraftInput["languageFields"],
  current: NonNullable<CreateResumeDraftInput["languageFields"]>,
) {
  const openingById = new Map(opening?.map(({ id, text }) => [id, text]));
  const currentIds = new Set(current.map(({ id }) => id));
  const upsert = current.filter(({ id, text }) => openingById.get(id) !== text);
  const removedIds = [...openingById.keys()].filter(
    (id) => !currentIds.has(id),
  );
  return { upsert, removedIds };
}

export function referenceLanguageFieldChanges(
  opening: CreateResumeDraftInput["languageFields"],
  current: CreateResumeDraftInput["languageFields"],
  evidence: Parameters<typeof referenceLanguageFields>[1],
) {
  if (!current || opening === current) return undefined;
  const { upsert, removedIds } = languageFieldChanges(opening, current);
  if (!upsert.length && !removedIds.length) return undefined;
  return {
    ...(upsert.length
      ? { upsert: referenceLanguageFields(upsert, evidence) }
      : {}),
    ...(removedIds.length ? { removedIds } : {}),
  };
}
