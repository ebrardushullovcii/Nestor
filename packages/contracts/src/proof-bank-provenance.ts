import { normalizeEmployerKey } from "./job-finder-intelligence";
import type {
  CandidateExperience,
  CandidateProfile,
  CandidateProject,
  CandidateProofBankEntry,
} from "./profile";

export type ProofBankAttributionKind =
  | "experience"
  | "employer"
  | "project"
  | "unattributed";

export interface ResolvedProofBankProjectRef {
  id: string;
  name: string;
  role: string | null;
}

export interface ResolvedProofBankProvenance {
  attribution: ProofBankAttributionKind;
  /** True when explicitly stored on the proof entry; false when reconciled from saved experiences/projects. */
  explicit: boolean;
  experienceId: string | null;
  employerName: string | null;
  roleTitle: string | null;
  startDate: string | null;
  endDate: string | null;
  isCurrent: boolean;
  projects: ResolvedProofBankProjectRef[];
  /** Human-readable provenance label naming the employer/role/project, or explicitly stating it is unattributed. */
  label: string;
}

export interface ProofBankEntryWithProvenance {
  entry: CandidateProofBankEntry;
  provenance: ResolvedProofBankProvenance;
}

export interface ModelProofBankProvenance {
  attribution: ProofBankAttributionKind;
  label: string;
  experienceId: string | null;
  employerName: string | null;
  roleTitle: string | null;
  projects?: ResolvedProofBankProjectRef[];
  note?: string;
}

export interface ModelProofBankEntry {
  provenance: ModelProofBankProvenance;
  id: string;
  title: string;
  claim: string;
  heroMetric: string | null;
  supportingContext: string | null;
  roleFamilies: string[];
  projectIds: string[];
  linkIds: string[];
}

export type ProofBankProvenanceProfile = Pick<
  CandidateProfile,
  "proofBank" | "experiences" | "projects"
>;

export const UNATTRIBUTED_PROOF_PROVENANCE_NOTE =
  "No employer or project is linked to this proof point. Do not attribute this metric or claim to an employer unless an experience record or the original resume explicitly connects it.";

const PROOF_STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "over",
  "across",
  "through",
  "using",
  "used",
  "built",
  "developed",
  "improved",
  "reduced",
  "increased",
  "cut",
  "about",
  "more",
  "than",
  "within",
  "per",
  "to",
  "of",
  "in",
  "on",
  "by",
  "at",
  "as",
  "an",
  "a",
  "or",
  "up",
  "was",
  "were",
  "are",
  "is",
  "be",
  "been",
  "has",
  "have",
  "had",
  "its",
  "their",
  "our",
  "all",
  "new",
  "via",
  "also",
  "while",
  "after",
  "before",
]);

function trimNullable(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function normalizeMatchText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9%+#.]+/gu, " ")
    .replace(/(?:^|\s)[.#+]+(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeExactLabel(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

function contentTokens(value: string | null | undefined): Set<string> {
  const normalized = normalizeMatchText(value);
  if (!normalized) return new Set();
  const tokens = new Set<string>();
  for (const token of normalized.split(" ")) {
    if (!token || PROOF_STOP_WORDS.has(token)) continue;
    if (token.length >= 3 || /\d/u.test(token)) {
      tokens.add(token);
    }
  }
  return tokens;
}

function extractMetricTokens(value: string | null | undefined): Set<string> {
  const normalized = normalizeMatchText(value);
  if (!normalized) return new Set();
  const matches = normalized.match(/\b\d+(?:[.,]\d+)?%?\b/gu) ?? [];
  const metrics = new Set<string>();
  for (const match of matches) {
    if (/^(?:19|20)\d{2}$/u.test(match)) continue;
    metrics.add(match);
  }
  return metrics;
}

function buildProvenanceLabel(input: {
  attribution: ProofBankAttributionKind;
  employerName: string | null;
  roleTitle: string | null;
  projects: readonly ResolvedProofBankProjectRef[];
}): string {
  const projectSuffix =
    input.projects.length > 0
      ? `${input.projects.length === 1 ? "Project" : "Projects"}: ${input.projects
          .map((project) => project.name)
          .join(", ")}`
      : null;

  if (input.attribution === "unattributed") {
    return "Unattributed (no employer or project linked)";
  }

  if (input.attribution === "project") {
    return projectSuffix ?? "Unattributed (no employer or project linked)";
  }

  const base =
    input.employerName && input.roleTitle
      ? `${input.employerName} — ${input.roleTitle}`
      : input.employerName
        ? input.employerName
        : input.roleTitle
          ? `${input.roleTitle} (no employer named)`
          : "Unattributed (no employer or project linked)";

  return projectSuffix ? `${base} (${projectSuffix})` : base;
}

function formatExperienceProvenance(
  experience: CandidateExperience,
  entry: CandidateProofBankEntry,
  projects: ResolvedProofBankProjectRef[],
  explicit: boolean,
): ResolvedProofBankProvenance {
  const employerName =
    trimNullable(experience.companyName) ?? trimNullable(entry.employerName);
  const roleTitle =
    trimNullable(experience.title) ?? trimNullable(entry.roleTitle);
  return {
    attribution: "experience",
    explicit,
    experienceId: experience.id,
    employerName,
    roleTitle,
    startDate: trimNullable(experience.startDate),
    endDate: experience.isCurrent
      ? "present"
      : trimNullable(experience.endDate),
    isCurrent: experience.isCurrent,
    projects,
    label: buildProvenanceLabel({
      attribution: "experience",
      employerName,
      roleTitle,
      projects,
    }),
  };
}

function formatEmployerProvenance(input: {
  employerName: string | null;
  roleTitle: string | null;
  projects: ResolvedProofBankProjectRef[];
  explicit: boolean;
}): ResolvedProofBankProvenance {
  return {
    attribution: "employer",
    explicit: input.explicit,
    experienceId: null,
    employerName: input.employerName,
    roleTitle: input.roleTitle,
    startDate: null,
    endDate: null,
    isCurrent: false,
    projects: input.projects,
    label: buildProvenanceLabel({
      attribution: "employer",
      employerName: input.employerName,
      roleTitle: input.roleTitle,
      projects: input.projects,
    }),
  };
}

function formatProjectProvenance(
  projects: ResolvedProofBankProjectRef[],
  explicit: boolean,
): ResolvedProofBankProvenance {
  return {
    attribution: "project",
    explicit,
    experienceId: null,
    employerName: null,
    roleTitle: null,
    startDate: null,
    endDate: null,
    isCurrent: false,
    projects,
    label: buildProvenanceLabel({
      attribution: "project",
      employerName: null,
      roleTitle: null,
      projects,
    }),
  };
}

function formatUnattributedProvenance(): ResolvedProofBankProvenance {
  return {
    attribution: "unattributed",
    explicit: false,
    experienceId: null,
    employerName: null,
    roleTitle: null,
    startDate: null,
    endDate: null,
    isCurrent: false,
    projects: [],
    label: buildProvenanceLabel({
      attribution: "unattributed",
      employerName: null,
      roleTitle: null,
      projects: [],
    }),
  };
}

function containsWholePhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

function canonicalEmployerOwnerKey(
  companyName: string | null | undefined,
  fallbackId: string,
): string {
  const exact = normalizeExactLabel(companyName);
  if (!exact) return `exp:${fallbackId}`;
  const key = normalizeEmployerKey(companyName ?? "");
  return key || exact;
}

interface CandidateMatchScore {
  kind: "experience" | "project";
  id: string;
  ownerKey: string;
  experience?: CandidateExperience;
  project?: CandidateProject;
  exactSubstring: boolean;
  bestUnitContainment: number;
  bestUnitShared: number;
  corpusContainment: number;
  sharedCorpus: number;
  strong: boolean;
  score: number;
}

function scoreCandidatesAgainstProof(
  entry: CandidateProofBankEntry,
  experiences: readonly CandidateExperience[],
  projects: readonly CandidateProject[],
): CandidateMatchScore[] {
  const proofCombined = [
    entry.title,
    entry.claim,
    entry.heroMetric,
    entry.supportingContext,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" ");
  const normalizedCombined = normalizeMatchText(proofCombined);
  const proofTokens = contentTokens(proofCombined);
  const proofMetrics = [
    ...extractMetricTokens(
      [entry.heroMetric, entry.claim]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(" "),
    ),
  ];
  const proofUnits = [entry.claim, entry.supportingContext]
    .map((unit) => ({
      normalized: normalizeMatchText(unit),
      tokens: contentTokens(unit),
    }))
    .filter((unit) => unit.normalized.length > 0);

  const scoreUnits = (
    units: readonly string[],
    corpus: string,
  ): Omit<
    CandidateMatchScore,
    "kind" | "id" | "ownerKey" | "experience" | "project"
  > => {
    const corpusTokens = contentTokens(corpus);
    const corpusMetrics = extractMetricTokens(corpus);
    let exactSubstring = false;
    let bestUnitContainment = 0;
    let bestUnitShared = 0;

    for (const unit of units) {
      const normalizedUnit = normalizeMatchText(unit);
      if (!normalizedUnit) continue;
      const unitTokens = contentTokens(unit);
      for (const proofUnit of proofUnits) {
        if (
          (proofUnit.normalized.length >= 20 &&
            normalizedUnit.includes(proofUnit.normalized)) ||
          (normalizedUnit.length >= 20 &&
            normalizedCombined.includes(normalizedUnit))
        ) {
          exactSubstring = true;
        }
        if (proofUnit.tokens.size >= 3) {
          let shared = 0;
          for (const token of proofUnit.tokens) {
            if (unitTokens.has(token)) shared += 1;
          }
          const containment = shared / proofUnit.tokens.size;
          if (
            containment > bestUnitContainment ||
            (containment === bestUnitContainment && shared > bestUnitShared)
          ) {
            bestUnitContainment = containment;
            bestUnitShared = shared;
          }
        }
      }
    }

    let sharedCorpus = 0;
    for (const token of proofTokens) {
      if (corpusTokens.has(token)) sharedCorpus += 1;
    }
    const corpusContainment =
      proofTokens.size >= 4 ? sharedCorpus / proofTokens.size : 0;
    const matchedMetrics = proofMetrics.filter((metric) =>
      corpusMetrics.has(metric),
    );
    const strong =
      exactSubstring ||
      (bestUnitContainment >= 0.7 && bestUnitShared >= 4) ||
      (corpusContainment >= 0.65 &&
        sharedCorpus >= 6 &&
        (proofMetrics.length === 0 || matchedMetrics.length > 0));
    const score =
      (exactSubstring ? 2.0 : 0) +
      Math.max(bestUnitContainment, corpusContainment) +
      (proofMetrics.length > 0
        ? 0.25 * (matchedMetrics.length / proofMetrics.length)
        : 0);

    return {
      exactSubstring,
      bestUnitContainment,
      bestUnitShared,
      corpusContainment,
      sharedCorpus,
      strong,
      score,
    };
  };

  const candidates: CandidateMatchScore[] = [];

  for (const experience of experiences) {
    if (experience.isDraft) continue;
    const units = [experience.summary, ...experience.achievements].filter(
      (part): part is string => Boolean(part?.trim()),
    );
    if (units.length === 0) continue;
    const corpus = [experience.title, experience.companyName, ...units]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(" ");
    candidates.push({
      kind: "experience",
      id: experience.id,
      ownerKey: canonicalEmployerOwnerKey(
        experience.companyName,
        experience.id,
      ),
      experience,
      ...scoreUnits(units, corpus),
    });
  }

  for (const project of projects) {
    const units = [project.summary, project.outcome].filter(
      (part): part is string => Boolean(part?.trim()),
    );
    if (units.length === 0) continue;
    const corpus = [project.name, project.role, ...units]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(" ");
    candidates.push({
      kind: "project",
      id: project.id,
      ownerKey: `project:${project.id}`,
      project,
      ...scoreUnits(units, corpus),
    });
  }

  return candidates.sort((left, right) => right.score - left.score);
}

function disambiguateSameEmployerExperiences(
  entry: CandidateProofBankEntry,
  experiences: readonly CandidateExperience[],
  explicitRoleTitle: string | null,
  projects: ResolvedProofBankProjectRef[],
  explicit: boolean,
): ResolvedProofBankProvenance {
  if (experiences.length === 1) {
    return formatExperienceProvenance(
      experiences[0]!,
      entry,
      projects,
      explicit,
    );
  }

  if (explicitRoleTitle) {
    const normalizedRole = normalizeExactLabel(explicitRoleTitle);
    const roleMatches = experiences.filter(
      (exp) => normalizeExactLabel(exp.title) === normalizedRole,
    );
    if (roleMatches.length === 1) {
      return formatExperienceProvenance(
        roleMatches[0]!,
        entry,
        projects,
        explicit,
      );
    }
  }

  const scored = scoreCandidatesAgainstProof(entry, experiences, []);
  const top1 = scored[0];
  const top2 = scored[1];
  if (
    top1 &&
    top1.experience &&
    top1.strong &&
    (!top2 || top1.score - top2.score >= 0.2)
  ) {
    return formatExperienceProvenance(
      top1.experience,
      entry,
      projects,
      explicit,
    );
  }

  const employerName =
    trimNullable(entry.employerName) ??
    trimNullable(experiences[0]?.companyName);
  return formatEmployerProvenance({
    employerName,
    roleTitle: explicitRoleTitle,
    projects,
    explicit,
  });
}

function findMatchingExperiencesByEmployerName(
  employerName: string,
  experiences: readonly CandidateExperience[],
): CandidateExperience[] {
  const nonDraft = experiences.filter((exp) => !exp.isDraft);
  const exactNeedle = normalizeExactLabel(employerName);
  if (!exactNeedle) return [];
  const exactMatches = nonDraft.filter(
    (exp) => normalizeExactLabel(exp.companyName) === exactNeedle,
  );
  if (exactMatches.length > 0) return exactMatches;

  const employerKey = normalizeEmployerKey(employerName);
  if (!employerKey) return [];
  const keyMatches = nonDraft.filter(
    (exp) => normalizeEmployerKey(exp.companyName ?? "") === employerKey,
  );
  const distinctExactNames = new Set(
    keyMatches
      .map((exp) => normalizeExactLabel(exp.companyName))
      .filter(Boolean),
  );
  // Only fall back to legal-suffix-stripped matching when it maps to one employer.
  return distinctExactNames.size === 1 ? keyMatches : [];
}

function resolveByDirectNameMention(
  entry: CandidateProofBankEntry,
  experiences: readonly CandidateExperience[],
  projects: readonly CandidateProject[],
): ResolvedProofBankProvenance | null {
  const proofText = normalizeExactLabel(
    [entry.title, entry.claim, entry.supportingContext]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(" "),
  );
  if (!proofText) return null;

  const nonDraftExperiences = experiences.filter((exp) => !exp.isDraft);
  const employerGroups = new Map<
    string,
    {
      canonicalName: string;
      exactNames: Set<string>;
      experiences: CandidateExperience[];
    }
  >();
  for (const exp of nonDraftExperiences) {
    const companyName = trimNullable(exp.companyName);
    if (!companyName) continue;
    const exact = normalizeExactLabel(companyName);
    if (!exact) continue;
    const key = normalizeEmployerKey(companyName) || exact;
    const group = employerGroups.get(key) ?? {
      canonicalName: companyName,
      exactNames: new Set<string>(),
      experiences: [],
    };
    group.exactNames.add(exact);
    group.experiences.push(exp);
    employerGroups.set(key, group);
  }

  const mentionedEmployerGroups: Array<{
    canonicalName: string;
    experiences: CandidateExperience[];
  }> = [];
  for (const [key, group] of employerGroups) {
    const exactMatched = [...group.exactNames].some(
      (exact) => exact.length >= 4 && containsWholePhrase(proofText, exact),
    );
    const strippedMatched =
      !exactMatched &&
      group.exactNames.size === 1 &&
      key.length >= 4 &&
      containsWholePhrase(proofText, key);
    if (exactMatched || strippedMatched) {
      mentionedEmployerGroups.push({
        canonicalName: group.canonicalName,
        experiences: group.experiences,
      });
    }
  }

  const mentionedProjects = projects.filter((project) => {
    const exact = normalizeExactLabel(project.name);
    return exact.length >= 4 && containsWholePhrase(proofText, exact);
  });

  if (mentionedEmployerGroups.length === 1 && mentionedProjects.length === 0) {
    return disambiguateSameEmployerExperiences(
      entry,
      mentionedEmployerGroups[0]!.experiences,
      null,
      [],
      false,
    );
  }

  if (mentionedEmployerGroups.length === 0 && mentionedProjects.length === 1) {
    const project = mentionedProjects[0]!;
    return formatProjectProvenance(
      [
        {
          id: project.id,
          name: project.name,
          role: trimNullable(project.role),
        },
      ],
      false,
    );
  }

  return null;
}

/**
 * Resolves explicit employer/role/project provenance for a single proof-bank
 * entry. Explicit links on the entry always win; legacy entries without links
 * are reconciled conservatively against saved experiences/projects and marked
 * `unattributed` whenever no unique, unambiguous source exists.
 */
export function resolveProofEntryProvenance(
  entry: CandidateProofBankEntry,
  profile: Pick<CandidateProfile, "experiences" | "projects">,
): ResolvedProofBankProvenance {
  const projectById = new Map(
    profile.projects.map((project) => [project.id, project]),
  );
  const explicitProjects: ResolvedProofBankProjectRef[] = entry.projectIds
    .map((id) => projectById.get(id))
    .filter((project): project is CandidateProject => Boolean(project))
    .map((project) => ({
      id: project.id,
      name: project.name,
      role: trimNullable(project.role),
    }));

  const explicitExperienceId = trimNullable(entry.experienceId);
  if (explicitExperienceId) {
    const matchedExperience =
      profile.experiences.find(
        (exp) => !exp.isDraft && exp.id === explicitExperienceId,
      ) ?? profile.experiences.find((exp) => exp.id === explicitExperienceId);
    if (matchedExperience) {
      return formatExperienceProvenance(
        matchedExperience,
        entry,
        explicitProjects,
        true,
      );
    }
  }

  const explicitEmployerName = trimNullable(entry.employerName);
  const explicitRoleTitle = trimNullable(entry.roleTitle);
  if (explicitEmployerName) {
    const matchingExperiences = findMatchingExperiencesByEmployerName(
      explicitEmployerName,
      profile.experiences,
    );
    if (matchingExperiences.length > 0) {
      return disambiguateSameEmployerExperiences(
        entry,
        matchingExperiences,
        explicitRoleTitle,
        explicitProjects,
        true,
      );
    }
    return formatEmployerProvenance({
      employerName: explicitEmployerName,
      roleTitle: explicitRoleTitle,
      projects: explicitProjects,
      explicit: true,
    });
  }

  if (explicitRoleTitle) {
    const normalizedRole = normalizeExactLabel(explicitRoleTitle);
    const matchingExperiences = profile.experiences.filter(
      (exp) =>
        !exp.isDraft &&
        !trimNullable(exp.companyName) &&
        normalizeExactLabel(exp.title) === normalizedRole,
    );
    if (matchingExperiences.length === 1) {
      return formatExperienceProvenance(
        matchingExperiences[0]!,
        entry,
        explicitProjects,
        true,
      );
    }
    return formatEmployerProvenance({
      employerName: null,
      roleTitle: explicitRoleTitle,
      projects: explicitProjects,
      explicit: true,
    });
  }

  if (explicitProjects.length > 0) {
    return formatProjectProvenance(explicitProjects, true);
  }

  // Legacy unlinked entry: try direct unique name mention, then strict
  // achievement/project text grounding with a fail-closed ambiguity guard.
  const directMention = resolveByDirectNameMention(
    entry,
    profile.experiences,
    profile.projects,
  );
  if (directMention) {
    return directMention;
  }

  const scored = scoreCandidatesAgainstProof(
    entry,
    profile.experiences,
    profile.projects,
  );
  const top1 = scored[0];
  if (!top1 || !top1.strong) {
    return formatUnattributedProvenance();
  }

  const bestOtherOwner = scored.find(
    (candidate) => candidate.ownerKey !== top1.ownerKey,
  );
  const blockedByOtherOwner =
    bestOtherOwner !== undefined &&
    (bestOtherOwner.strong ||
      top1.score - bestOtherOwner.score < 0.3 ||
      (bestOtherOwner.bestUnitContainment >= 0.55 &&
        bestOtherOwner.bestUnitShared >= 3) ||
      bestOtherOwner.corpusContainment >= 0.5);

  if (blockedByOtherOwner) {
    return formatUnattributedProvenance();
  }

  if (top1.kind === "project" && top1.project) {
    return formatProjectProvenance(
      [
        {
          id: top1.project.id,
          name: top1.project.name,
          role: trimNullable(top1.project.role),
        },
      ],
      false,
    );
  }

  if (top1.kind === "experience" && top1.experience) {
    const sameOwnerCompetitor = scored.find(
      (candidate) =>
        candidate.id !== top1.id && candidate.ownerKey === top1.ownerKey,
    );
    if (sameOwnerCompetitor && top1.score - sameOwnerCompetitor.score < 0.2) {
      return formatEmployerProvenance({
        employerName: trimNullable(top1.experience.companyName),
        roleTitle: null,
        projects: [],
        explicit: false,
      });
    }
    return formatExperienceProvenance(top1.experience, entry, [], false);
  }

  return formatUnattributedProvenance();
}

export function resolveProofBankProvenance(
  profile: ProofBankProvenanceProfile,
): ProofBankEntryWithProvenance[] {
  return profile.proofBank.map((entry) => ({
    entry,
    provenance: resolveProofEntryProvenance(entry, profile),
  }));
}

export function toModelProofBankProvenance(
  provenance: ResolvedProofBankProvenance,
): ModelProofBankProvenance {
  return {
    attribution: provenance.attribution,
    label: provenance.label,
    experienceId: provenance.experienceId,
    employerName: provenance.employerName,
    roleTitle: provenance.roleTitle,
    ...(provenance.projects.length > 0
      ? { projects: provenance.projects }
      : {}),
    ...(provenance.attribution === "unattributed"
      ? { note: UNATTRIBUTED_PROOF_PROVENANCE_NOTE }
      : {}),
  };
}

/**
 * Formats proof-bank entries for model consumption with explicit employer,
 * role, or project provenance (or explicit unattributed warning) leading every
 * record so models never receive a flat, unattributed list of metrics.
 */
export function formatProofBankForModel(
  profile: ProofBankProvenanceProfile,
): ModelProofBankEntry[] {
  return resolveProofBankProvenance(profile).map(({ entry, provenance }) => ({
    provenance: toModelProofBankProvenance(provenance),
    id: entry.id,
    title: entry.title,
    claim: entry.claim,
    heroMetric: entry.heroMetric,
    supportingContext: entry.supportingContext,
    roleFamilies: entry.roleFamilies,
    projectIds: entry.projectIds,
    linkIds: entry.linkIds,
  }));
}
