import {
  EMPLOYER_SUFFIXES,
  normalizeEmployerKey,
} from "./job-finder-intelligence";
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

export type ProofBankProvenanceSource = "saved" | "inferred" | "none";

export interface ResolvedProofBankProjectRef {
  id: string;
  name: string;
  role: string | null;
}

export interface ResolvedProofBankProvenance {
  attribution: ProofBankAttributionKind;
  /** Distinguishes saved provenance from conservatively inferred or absent links. */
  source: ProofBankProvenanceSource;
  /** True when explicitly stored on the proof entry; false when inferred or unattributed. */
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
  /** Optional guidance note for inferred, draft/missing-link, or unattributed entries. */
  note?: string;
}

export interface ProofBankEntryWithProvenance {
  entry: CandidateProofBankEntry;
  provenance: ResolvedProofBankProvenance;
}

export interface ModelProofBankProvenance {
  attribution: ProofBankAttributionKind;
  source: ProofBankProvenanceSource;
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

export const INFERRED_PROOF_PROVENANCE_NOTE =
  "Inferred from matching saved experience or project evidence (not explicitly saved on the proof entry). Verify against experiences or the original imported resume before attributing.";

export const MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE =
  "The linked experience record on this proof point is missing or still a draft. Do not attribute this metric or claim to another employer.";

const PROOF_STOP_WORDS = new Set(
  "the and for with from that this into over across through using used built developed improved reduced increased cut about more than within per to of in on by at as an a or up was were are is be been has have had its their our all new via also while after before".split(
    " ",
  ),
);

const HAS_CJK_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const CJK_RUN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}/gu;

const EMBEDDED_LATIN_TOKEN_PATTERN =
  /(?<![\p{Script=Latin}\p{N}])[\p{Script=Latin}\p{N}+#.]{2,}(?![\p{Script=Latin}\p{N}])/gu;

function trimNullable(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Folds Latin/Greek/Cyrillic combining diacritics (U+0300–U+036F) while
 * leaving Japanese dakuten/handakuten (U+3099/U+309A) intact.
 */
function foldLatinDiacritics(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .normalize("NFKC");
}

/**
 * Preserves meaningful name punctuation (+, -, &, /, .) and all Unicode letters
 * so distinct legal or brand names (e.g. "A+B Systems" vs "A-B Systems",
 * "Orchid LLC" vs "Orchid Ltd") never collide, while equating equivalent accents
 * ("Café" === "Cafe") and dotted legal abbreviations ("L.L.C." === "LLC").
 */
export function normalizeProofEntityName(
  value: string | null | undefined,
): string {
  if (!value) return "";
  return foldLatinDiacritics(value)
    .replace(
      /(?<![\p{L}\p{N}])[a-z](?:\s*\.\s*[a-z])+\.?(?![\p{L}\p{N}])/giu,
      (abbr) => {
        const collapsed = abbr.replace(/[.\s]/gu, "").toLowerCase();
        return EMPLOYER_SUFFIXES.has(collapsed) ? collapsed : abbr;
      },
    )
    .toLowerCase()
    .replace(/\s*,\s*/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[.,;:!?\s]+|[.,;:!?\s]+$/gu, "")
    .trim();
}

function hasExplicitLegalSuffix(companyName: string): boolean {
  const tokens = foldLatinDiacritics(companyName)
    .replace(
      /(?<![\p{L}\p{N}])[a-z](?:\s*\.\s*[a-z])+\.?(?![\p{L}\p{N}])/giu,
      (abbr) => abbr.replace(/[.\s]/gu, "").toLowerCase(),
    )
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  return tokens.length > 1 && EMPLOYER_SUFFIXES.has(tokens.at(-1)!);
}

/**
 * Unicode-aware normalization for achievement text comparison. Preserves all
 * Unicode letters/numbers (including Japanese/CJK/Cyrillic/accented Latin) and
 * metric/tech symbols (%, +, #, .).
 */
function normalizeMatchText(value: string | null | undefined): string {
  if (!value) return "";
  return foldLatinDiacritics(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%+#.]+/gu, " ")
    .replace(/(?:^|\s)[.#+]+(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function contentTokens(value: string | null | undefined): Set<string> {
  const normalized = normalizeMatchText(value);
  if (!normalized) return new Set();
  const tokens = new Set<string>();
  for (const token of normalized.split(" ")) {
    if (!token || PROOF_STOP_WORDS.has(token)) continue;
    const cjkRuns = token.match(CJK_RUN_PATTERN);
    if (cjkRuns) {
      for (const run of cjkRuns) {
        const chars = [...run];
        if (chars.length === 2) {
          tokens.add(run);
        } else {
          for (let i = 0; i < chars.length - 1; i += 1) {
            tokens.add(`${chars[i]!}${chars[i + 1]!}`);
          }
        }
      }
      for (const latin of token.match(EMBEDDED_LATIN_TOKEN_PATTERN) ?? []) {
        if (!PROOF_STOP_WORDS.has(latin)) {
          tokens.add(latin);
        }
      }
      for (const metric of extractMetricTokens(token)) {
        tokens.add(metric);
      }
      continue;
    }
    if (token.length >= 3 || /\d/u.test(token)) {
      tokens.add(token);
    }
  }
  return tokens;
}

/**
 * Extracts quantitative metric tokens while preserving `%` and unit suffixes so
 * `"30%"` stays distinct from `"30"` and `"10%"`, and numbers adjacent to CJK
 * characters (e.g. `"検索クエリを60%高速化"`) are captured. Standalone 4-digit
 * years are excluded because they are dates rather than result metrics.
 */
export function extractMetricTokens(
  value: string | null | undefined,
): Set<string> {
  const normalized = normalizeMatchText(value).replace(
    /(?<=\d),(?=\d{3}(?!\d))/gu,
    "",
  );
  if (!normalized) return new Set();
  const matches =
    normalized.match(
      /(?<![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}.])\d+(?:[.,]\d+)?(?:%|(?:ms|gb|tb|mb|kb|rps|qps|[kmbxs])(?![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]))?/giu,
    ) ?? [];
  const metrics = new Set<string>();
  for (const match of matches) {
    const clean = match.toLowerCase();
    if (/^(?:19|20)\d{2}$/u.test(clean)) continue;
    metrics.add(clean);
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
    if (!projectSuffix) {
      return "Unattributed (no employer or project linked)";
    }
    return input.roleTitle
      ? `${projectSuffix} — ${input.roleTitle}`
      : projectSuffix;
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
    source: explicit ? "saved" : "inferred",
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
    ...(explicit ? {} : { note: INFERRED_PROOF_PROVENANCE_NOTE }),
  };
}

function formatEmployerProvenance(input: {
  employerName: string | null;
  roleTitle: string | null;
  projects: ResolvedProofBankProjectRef[];
  explicit: boolean;
  note?: string;
}): ResolvedProofBankProvenance {
  const note =
    input.note ?? (input.explicit ? undefined : INFERRED_PROOF_PROVENANCE_NOTE);
  return {
    attribution: "employer",
    source: input.explicit ? "saved" : "inferred",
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
    ...(note ? { note } : {}),
  };
}

function formatProjectProvenance(
  projects: ResolvedProofBankProjectRef[],
  explicit: boolean,
  roleTitle: string | null = null,
  note?: string,
): ResolvedProofBankProvenance {
  const resolvedNote =
    note ?? (explicit ? undefined : INFERRED_PROOF_PROVENANCE_NOTE);
  return {
    attribution: "project",
    source: explicit ? "saved" : "inferred",
    explicit,
    experienceId: null,
    employerName: null,
    roleTitle,
    startDate: null,
    endDate: null,
    isCurrent: false,
    projects,
    label: buildProvenanceLabel({
      attribution: "project",
      employerName: null,
      roleTitle,
      projects,
    }),
    ...(resolvedNote ? { note: resolvedNote } : {}),
  };
}

function formatUnattributedProvenance(
  note = UNATTRIBUTED_PROOF_PROVENANCE_NOTE,
): ResolvedProofBankProvenance {
  return {
    attribution: "unattributed",
    source: "none",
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
    note,
  };
}

/**
 * Exact employer owner key for ambiguity detection. Distinct legal entities
 * (e.g. "Orchid LLC" vs "Orchid Ltd") stay distinct owners so cross-entity
 * ambiguity is never silently collapsed.
 */
function exactEmployerOwnerKey(
  companyName: string | null | undefined,
  fallbackId: string,
): string {
  const exact = normalizeProofEntityName(companyName);
  return exact ? `employer:${exact}` : `exp:${fallbackId}`;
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
  allRequiredMetricsMatch: boolean;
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
  const requiredMetrics = [
    ...extractMetricTokens(
      [entry.title, entry.heroMetric, entry.claim]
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
      const minExactLen = HAS_CJK_PATTERN.test(normalizedUnit) ? 8 : 20;
      for (const proofUnit of proofUnits) {
        const minProofLen = HAS_CJK_PATTERN.test(proofUnit.normalized) ? 8 : 20;
        if (
          (proofUnit.normalized.length >= minProofLen &&
            normalizedUnit.includes(proofUnit.normalized)) ||
          (normalizedUnit.length >= minExactLen &&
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
    const matchedMetrics = requiredMetrics.filter((metric) =>
      corpusMetrics.has(metric),
    );
    // Every quantitative metric stated in claim or heroMetric must agree with
    // the matched experience/project so a 30% result can never match a 10% role.
    const allRequiredMetricsMatch =
      requiredMetrics.length === 0 ||
      matchedMetrics.length === requiredMetrics.length;
    const strong =
      allRequiredMetricsMatch &&
      (exactSubstring ||
        (bestUnitContainment >= 0.7 && bestUnitShared >= 4) ||
        (corpusContainment >= 0.65 && sharedCorpus >= 6));
    const score =
      (exactSubstring && allRequiredMetricsMatch ? 2.0 : 0) +
      Math.max(bestUnitContainment, corpusContainment) +
      (requiredMetrics.length > 0
        ? 0.25 * (matchedMetrics.length / requiredMetrics.length)
        : 0);

    return {
      exactSubstring,
      bestUnitContainment,
      bestUnitShared,
      corpusContainment,
      sharedCorpus,
      allRequiredMetricsMatch,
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
      ownerKey: exactEmployerOwnerKey(experience.companyName, experience.id),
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

function findMatchingExperiencesByEmployerName(
  employerName: string,
  experiences: readonly CandidateExperience[],
): CandidateExperience[] {
  const nonDraft = experiences.filter((exp) => !exp.isDraft);
  const exactNeedle = normalizeProofEntityName(employerName);
  if (!exactNeedle) return [];
  const exactMatches = nonDraft.filter(
    (exp) => normalizeProofEntityName(exp.companyName) === exactNeedle,
  );
  if (exactMatches.length > 0) return exactMatches;

  // Never equate two different explicit legal entities (e.g. "Orchid Ltd" vs
  // "Orchid LLC") or distinct punctuated names ("A+B" vs "A-B"). Only allow
  // suffix-free matching when the saved employer label itself has no suffix and
  // maps to a single distinct company name in saved experiences.
  if (hasExplicitLegalSuffix(employerName)) return [];
  if (/[+&/-]/u.test(exactNeedle)) return [];

  const employerKey = normalizeEmployerKey(employerName);
  if (!employerKey) return [];
  const keyMatches = nonDraft.filter(
    (exp) => normalizeEmployerKey(exp.companyName ?? "") === employerKey,
  );
  const distinctExactNames = new Set(
    keyMatches
      .map((exp) => normalizeProofEntityName(exp.companyName))
      .filter(Boolean),
  );
  return distinctExactNames.size === 1 ? keyMatches : [];
}

function narrowExplicitEmployerToExperience(
  entry: CandidateProofBankEntry,
  matchingExperiences: readonly CandidateExperience[],
  explicitEmployerName: string,
  explicitRoleTitle: string | null,
  projects: ResolvedProofBankProjectRef[],
): ResolvedProofBankProvenance {
  if (explicitRoleTitle) {
    const normalizedRole = normalizeProofEntityName(explicitRoleTitle);
    const roleMatches = matchingExperiences.filter(
      (exp) => normalizeProofEntityName(exp.title) === normalizedRole,
    );
    // Never overwrite a conflicting saved roleTitle with a different role's title.
    if (roleMatches.length === 0) {
      return formatEmployerProvenance({
        employerName: explicitEmployerName,
        roleTitle: explicitRoleTitle,
        projects,
        explicit: true,
      });
    }
    if (roleMatches.length === 1) {
      return formatExperienceProvenance(roleMatches[0]!, entry, projects, true);
    }
    const scored = scoreCandidatesAgainstProof(entry, roleMatches, []);
    const top1 = scored[0];
    const top2 = scored[1];
    if (
      top1 &&
      top1.experience &&
      top1.strong &&
      (!top2 || top1.score - top2.score >= 0.2)
    ) {
      return formatExperienceProvenance(top1.experience, entry, projects, true);
    }
    return formatEmployerProvenance({
      employerName: explicitEmployerName,
      roleTitle: explicitRoleTitle,
      projects,
      explicit: true,
    });
  }

  // Without an explicit roleTitle, require actual achievement+metric evidence
  // before narrowing an employer-scoped proof to a specific role entry.
  const scored = scoreCandidatesAgainstProof(entry, matchingExperiences, []);
  const top1 = scored[0];
  const top2 = scored[1];
  if (
    top1 &&
    top1.experience &&
    top1.strong &&
    (!top2 || top1.score - top2.score >= 0.2)
  ) {
    return formatExperienceProvenance(top1.experience, entry, projects, true);
  }

  return formatEmployerProvenance({
    employerName: explicitEmployerName,
    roleTitle: null,
    projects,
    explicit: true,
  });
}

/**
 * Resolves explicit employer/role/project provenance for a single proof-bank
 * entry. Explicit saved links always take precedence and preserve their scope;
 * missing or draft experience links never silently re-attribute to another
 * employer. Legacy unlinked entries are conservatively reconciled against saved
 * experiences/projects with strict metric agreement and marked `source: "inferred"`
 * when uniquely grounded or `attribution: "unattributed"` whenever ambiguous.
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
  const explicitEmployerName = trimNullable(entry.employerName);
  const explicitRoleTitle = trimNullable(entry.roleTitle);

  if (explicitExperienceId) {
    const confirmedExperience = profile.experiences.find(
      (exp) => !exp.isDraft && exp.id === explicitExperienceId,
    );
    if (confirmedExperience) {
      return formatExperienceProvenance(
        confirmedExperience,
        entry,
        explicitProjects,
        true,
      );
    }
    // Explicit experienceId points to a draft or deleted experience: preserve
    // any explicit employer/project scope, or report unattributed — never fall
    // through to heuristic text matching against a different employer.
    if (explicitEmployerName) {
      return formatEmployerProvenance({
        employerName: explicitEmployerName,
        roleTitle: explicitRoleTitle,
        projects: explicitProjects,
        explicit: true,
        note: MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
      });
    }
    if (explicitProjects.length > 0) {
      return formatProjectProvenance(
        explicitProjects,
        true,
        explicitRoleTitle,
        MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
      );
    }
    return formatUnattributedProvenance(
      MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
    );
  }

  if (explicitEmployerName) {
    const matchingExperiences = findMatchingExperiencesByEmployerName(
      explicitEmployerName,
      profile.experiences,
    );
    if (matchingExperiences.length > 0) {
      return narrowExplicitEmployerToExperience(
        entry,
        matchingExperiences,
        explicitEmployerName,
        explicitRoleTitle,
        explicitProjects,
      );
    }
    return formatEmployerProvenance({
      employerName: explicitEmployerName,
      roleTitle: explicitRoleTitle,
      projects: explicitProjects,
      explicit: true,
    });
  }

  // Keep project-linked proofs with a role title at project scope rather than
  // reclassifying them as employer evidence.
  if (explicitProjects.length > 0) {
    return formatProjectProvenance(explicitProjects, true, explicitRoleTitle);
  }

  if (explicitRoleTitle) {
    const normalizedRole = normalizeProofEntityName(explicitRoleTitle);
    const matchingEmployerless = profile.experiences.filter(
      (exp) =>
        !exp.isDraft &&
        !trimNullable(exp.companyName) &&
        normalizeProofEntityName(exp.title) === normalizedRole,
    );
    if (matchingEmployerless.length === 1) {
      return formatExperienceProvenance(
        matchingEmployerless[0]!,
        entry,
        [],
        true,
      );
    }
    return formatEmployerProvenance({
      employerName: null,
      roleTitle: explicitRoleTitle,
      projects: [],
      explicit: true,
    });
  }

  // Legacy unlinked entry: strictly ground against saved experiences and
  // projects requiring metric agreement and an unambiguous margin across owners.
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
    source: provenance.source,
    label: provenance.label,
    experienceId: provenance.experienceId,
    employerName: provenance.employerName,
    roleTitle: provenance.roleTitle,
    ...(provenance.projects.length > 0
      ? { projects: provenance.projects }
      : {}),
    ...(provenance.note ? { note: provenance.note } : {}),
  };
}

/**
 * Formats proof-bank entries for model consumption with explicit employer,
 * role, or project provenance (distinguishing saved vs inferred vs unattributed)
 * leading every record so models never receive a flat, unattributed metric list.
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
