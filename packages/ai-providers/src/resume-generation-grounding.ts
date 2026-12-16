import {
  resolveProofBankProvenance,
  toModelProofBankProvenance,
  type ModelProofBankProvenance,
} from "@nestor/contracts";
import { z } from "zod";
import { buildResumeSkillContextFilter } from "./resume-skill-context";

import { canonicalSkillPhrase } from "./deterministic/resume-skill-grounding";
import type { CreateResumeDraftInput, TailorResumeInput } from "./shared";

const EvidenceReferenceSchema = z.string().trim().min(1);
const EvidenceReferenceListSchema = z.array(EvidenceReferenceSchema).min(1);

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

export interface ParsedEvidenceLinkedText {
  text: string;
  evidenceRefs: string[];
  inferred: boolean;
  assumption: string | null;
  jobRef: string | null;
  sourceAchievementIds: string[];
}

// Both sets are consulted with normalized tokens, so their entries are
// normalized the same way; a literal "predictable" would otherwise never meet
// the stem the text produces.

function normalizeNullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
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

const TIMELINE_MONTH_BY_NAME: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

interface ParsedTimelineDate {
  year: number;
  month: number | null;
  precision: "month" | "year";
  isCurrentToken?: boolean;
}

function parseTimelineDate(
  value: string | null | undefined,
): ParsedTimelineDate | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  if (/^(?:present|current|now)$/iu.test(trimmed)) {
    return { year: 0, month: null, precision: "month", isCurrentToken: true };
  }
  const iso = /^(\d{4})(?:-(\d{2})(?:-\d{2})?)?$/u.exec(trimmed);
  if (iso) {
    const year = Number(iso[1]);
    if (!iso[2]) return { year, month: null, precision: "year" };
    const month = Number(iso[2]);
    return month >= 1 && month <= 12
      ? { year, month, precision: "month" }
      : null;
  }
  const slash = /^(\d{1,2})\/(\d{4})$/u.exec(trimmed);
  if (slash) {
    const month = Number(slash[1]);
    const year = Number(slash[2]);
    return month >= 1 && month <= 12
      ? { year, month, precision: "month" }
      : null;
  }
  const named = /^([A-Za-z]+)\.?\s+(\d{4})$/u.exec(trimmed);
  if (named) {
    const month = TIMELINE_MONTH_BY_NAME[named[1]!.toLowerCase()] ?? null;
    const year = Number(named[2]);
    return month ? { year, month, precision: "month" } : null;
  }
  return null;
}

function formatMonthsDuration(totalMonths: number): string {
  if (totalMonths <= 0) return "< 1 month";
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  const parts: string[] = [];
  if (years > 0) parts.push(`${years} ${years === 1 ? "year" : "years"}`);
  if (months > 0) parts.push(`${months} ${months === 1 ? "month" : "months"}`);
  return parts.join(" ");
}

function formatMonthStamp(monthIndex: number): string {
  const year = Math.floor(monthIndex / 12);
  const month = (monthIndex % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function toMonthIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

interface TimelineRoleInput {
  startDate?: string | null;
  endDate?: string | null;
  isCurrent?: boolean;
}

function resolveRoleInterval(
  role: TimelineRoleInput,
  asOfDate: string,
): {
  duration: string | null;
  monthInterval: readonly [number, number] | null;
} {
  const start = parseTimelineDate(role.startDate);
  if (!start || start.isCurrentToken) {
    return { duration: null, monthInterval: null };
  }
  const asOf = parseTimelineDate(asOfDate);
  const parsedEnd = parseTimelineDate(role.endDate);
  const endsAtPresent = Boolean(role.isCurrent || parsedEnd?.isCurrentToken);
  const end = endsAtPresent ? asOf : parsedEnd;
  if (!end) {
    return { duration: null, monthInterval: null };
  }

  if (
    start.precision === "month" &&
    start.month !== null &&
    end.precision === "month" &&
    end.month !== null
  ) {
    const startIdx = toMonthIndex(start.year, start.month);
    const endIdxExclusive =
      toMonthIndex(end.year, end.month) + (endsAtPresent ? 0 : 1);
    const months = endIdxExclusive - startIdx;
    if (months < 0) return { duration: null, monthInterval: null };
    const effectiveMonths = months === 0 && endsAtPresent ? 1 : months;
    const base = formatMonthsDuration(effectiveMonths);
    return {
      duration: endsAtPresent ? `${base} as of ${asOfDate}` : base,
      monthInterval: [startIdx, Math.max(startIdx + 1, endIdxExclusive)],
    };
  }

  if (end.year < start.year) return { duration: null, monthInterval: null };
  if (endsAtPresent) {
    const approxYears = end.year - start.year;
    return {
      duration:
        approxYears > 0
          ? `~${approxYears} ${approxYears === 1 ? "year" : "years"} (${start.year} to ${asOfDate}, year-only start)`
          : `started in ${start.year} (as of ${asOfDate}, year-only start)`,
      monthInterval: null,
    };
  }
  return {
    duration: `${start.year} to ${end.year} (year-only dates)`,
    monthInterval: null,
  };
}

function computeNonOverlappingDatedSpan(
  intervals: readonly (readonly [number, number])[],
  asOfDate: string,
  hasCurrentRole: boolean,
): string | null {
  if (intervals.length === 0) return null;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of sorted) {
    const prev = merged.at(-1);
    if (!prev || start > prev[1]) {
      merged.push([start, end]);
    } else if (end > prev[1]) {
      prev[1] = end;
    }
  }
  const totalMonths = merged.reduce((sum, [start, end]) => sum + (end - start), 0);
  if (totalMonths <= 0) return null;
  const earliest = formatMonthStamp(merged[0]![0]);
  const latestEndIdx = merged.at(-1)![1];
  const latestLabel = hasCurrentRole
    ? asOfDate
    : formatMonthStamp(Math.max(0, latestEndIdx - 1));
  return `${formatMonthsDuration(totalMonths)} (${earliest} to ${latestLabel})`;
}

function uniqueSkillsCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function skillAppearsInRoleText(roleText: string, skill: string): boolean {
  const trimmed = skill.trim();
  if (!trimmed || !roleText) return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const flags = trimmed.length === 1 ? "u" : "iu";
  return new RegExp(
    `(^|[^A-Za-z0-9+#])${escaped}(?![A-Za-z0-9+#])`,
    flags,
  ).test(roleText);
}

function resolveRoleStatus(role: TimelineRoleInput): "current" | "ended" {
  const parsedEnd = parseTimelineDate(role.endDate);
  return role.isCurrent || parsedEnd?.isCurrentToken ? "current" : "ended";
}

export interface CareerTimelineSkillSpan {
  skill: string;
  datedSpan: string | null;
  roleRefs: string[];
  spansAllDatedRoles: boolean;
}

export interface CareerTimelineRoleSpan {
  experienceId: string;
  evidenceRef: string;
  title: string | null;
  companyName: string | null;
  startDate: string | null;
  endDate: string | null;
  isCurrent: boolean;
  status: "current" | "ended";
  duration: string | null;
  namedSkills?: string[];
}

export interface CareerTimelineFacts {
  asOfDate: string;
  recordedOverallYears: number | null;
  datedNonOverlappingSpan: string | null;
  roleSpans: CareerTimelineRoleSpan[];
  datedSkillSpans?: CareerTimelineSkillSpan[];
  undatedProfileSkills?: string[];
}

export function buildCareerTimelineFacts(input: {
  experiences: readonly {
    id: string;
    title: string | null;
    companyName: string | null;
    startDate: string | null;
    endDate: string | null;
    isCurrent: boolean;
    isDraft?: boolean;
    summary?: string | null;
    achievements?: readonly string[];
    skills?: readonly string[];
  }[];
  yearsExperience: number | null;
  skills?: readonly string[];
  asOfDate?: string;
}): CareerTimelineFacts {
  const asOfDate = input.asOfDate ?? new Date().toISOString().slice(0, 10);
  const intervals: Array<readonly [number, number]> = [];
  let hasCurrentWithInterval = false;
  const roleSpans: CareerTimelineRoleSpan[] = [];
  const candidateSkills = uniqueSkillsCaseInsensitive([
    ...(input.skills ?? []),
    ...input.experiences.flatMap((exp) => (exp.isDraft ? [] : (exp.skills ?? []))),
  ]);
  const roleRecords: Array<{
    evidenceRef: string;
    isCurrent: boolean;
    monthInterval: readonly [number, number] | null;
    namedSkillKeys: Set<string>;
  }> = [];

  for (const exp of input.experiences) {
    if (exp.isDraft) continue;
    const { duration, monthInterval } = resolveRoleInterval(exp, asOfDate);
    const status = resolveRoleStatus(exp);
    if (monthInterval) {
      intervals.push(monthInterval);
      if (status === "current") hasCurrentWithInterval = true;
    }
    const evidenceRef = `experience:${exp.id}:role`;
    let namedSkills: string[] | undefined;
    const namedSkillKeys = new Set<string>();
    if (candidateSkills.length > 0) {
      const explicitKeys = new Set(
        (exp.skills ?? []).map((skill) => skill.trim().toLowerCase()),
      );
      const roleText = [
        exp.title,
        exp.summary,
        ...(exp.achievements ?? []),
      ]
        .filter((part): part is string => Boolean(part?.trim()))
        .join("\n");
      namedSkills = candidateSkills.filter((skill) => {
        const key = skill.toLowerCase();
        const matched =
          explicitKeys.has(key) || skillAppearsInRoleText(roleText, skill);
        if (matched) namedSkillKeys.add(key);
        return matched;
      });
    }
    roleRecords.push({
      evidenceRef,
      isCurrent: status === "current",
      monthInterval,
      namedSkillKeys,
    });
    roleSpans.push({
      experienceId: exp.id,
      evidenceRef,
      title: exp.title,
      companyName: exp.companyName,
      startDate: exp.startDate,
      endDate: exp.endDate,
      isCurrent: exp.isCurrent,
      status,
      duration,
      ...(namedSkills !== undefined ? { namedSkills } : {}),
    });
  }

  let datedSkillSpans: CareerTimelineSkillSpan[] | undefined;
  let undatedProfileSkills: string[] | undefined;
  if (candidateSkills.length > 0) {
    const totalDatedRoles = roleRecords.filter(
      (record) => record.monthInterval !== null,
    ).length;
    datedSkillSpans = [];
    undatedProfileSkills = [];
    for (const skill of candidateSkills) {
      const key = skill.toLowerCase();
      const matching = roleRecords.filter((record) =>
        record.namedSkillKeys.has(key),
      );
      if (matching.length === 0) {
        undatedProfileSkills.push(skill);
        continue;
      }
      const matchingIntervals = matching
        .map((record) => record.monthInterval)
        .filter(
          (interval): interval is readonly [number, number] =>
            interval !== null,
        );
      const matchingHasCurrent = matching.some(
        (record) => record.monthInterval !== null && record.isCurrent,
      );
      datedSkillSpans.push({
        skill,
        datedSpan: computeNonOverlappingDatedSpan(
          matchingIntervals,
          asOfDate,
          matchingHasCurrent,
        ),
        roleRefs: matching.map((record) => record.evidenceRef),
        spansAllDatedRoles:
          totalDatedRoles > 0 && matchingIntervals.length === totalDatedRoles,
      });
    }
  }

  return {
    asOfDate,
    recordedOverallYears: input.yearsExperience,
    datedNonOverlappingSpan: computeNonOverlappingDatedSpan(
      intervals,
      asOfDate,
      hasCurrentWithInterval,
    ),
    roleSpans,
    ...(datedSkillSpans && datedSkillSpans.length > 0
      ? { datedSkillSpans }
      : {}),
    ...(undatedProfileSkills && undatedProfileSkills.length > 0
      ? { undatedProfileSkills }
      : {}),
  };
}

export interface DraftTimelineSkillSpan {
  skill: string;
  datedSpan: string | null;
  entryIds: string[];
  spansAllDatedRoles: boolean;
}

export interface DraftTimelineRoleSpan {
  entryId: string;
  title: string | null;
  subtitle: string | null;
  dateRange: string | null;
  startDate: string | null;
  endDate: string | null;
  isCurrent: boolean;
  status: "current" | "ended";
  duration: string | null;
  namedSkills?: string[];
}

export interface DraftTimelineFacts {
  asOfDate: string;
  datedNonOverlappingSpan: string | null;
  roleSpans: DraftTimelineRoleSpan[];
  datedSkillSpans?: DraftTimelineSkillSpan[];
}

export function buildDraftTimelineFacts(
  sections: readonly {
    id?: string;
    label?: string;
    kind: string;
    included?: boolean;
    bullets?: readonly {
      text: string;
      included?: boolean;
    }[];
    entries: readonly {
      id: string;
      included?: boolean;
      title: string | null;
      subtitle: string | null;
      dateRange: string | null;
      startDate: string | null;
      endDate: string | null;
      isCurrent: boolean;
      summary?: string | null;
      bullets?: readonly {
        text: string;
        included?: boolean;
      }[];
    }[];
  }[],
  asOfDate = new Date().toISOString().slice(0, 10),
): DraftTimelineFacts {
  const intervals: Array<readonly [number, number]> = [];
  let hasCurrentWithInterval = false;
  const roleSpans: DraftTimelineRoleSpan[] = [];
  const draftSkills = uniqueSkillsCaseInsensitive(
    sections.flatMap((section) => {
      if (section.included === false) return [];
      if (section.kind !== "skills" && section.kind !== "keywords") return [];
      const isLanguageSection =
        section.id === "section_languages" ||
        (section.label ?? "").trim().toLowerCase().includes("language");
      if (isLanguageSection) return [];
      return (section.bullets ?? [])
        .filter((bullet) => bullet.included !== false)
        .map((bullet) => bullet.text);
    }),
  );
  const roleRecords: Array<{
    entryId: string;
    isCurrent: boolean;
    monthInterval: readonly [number, number] | null;
    namedSkillKeys: Set<string>;
  }> = [];

  for (const section of sections) {
    if (section.kind !== "experience" || section.included === false) continue;
    for (const entry of section.entries) {
      if (entry.included === false) continue;
      const { duration, monthInterval } = resolveRoleInterval(entry, asOfDate);
      const status = resolveRoleStatus(entry);
      if (monthInterval) {
        intervals.push(monthInterval);
        if (status === "current") hasCurrentWithInterval = true;
      }
      let namedSkills: string[] | undefined;
      const namedSkillKeys = new Set<string>();
      if (draftSkills.length > 0) {
        const roleText = [
          entry.title,
          entry.summary,
          ...(entry.bullets ?? [])
            .filter((bullet) => bullet.included !== false)
            .map((bullet) => bullet.text),
        ]
          .filter((part): part is string => Boolean(part?.trim()))
          .join("\n");
        namedSkills = draftSkills.filter((skill) => {
          const matched = skillAppearsInRoleText(roleText, skill);
          if (matched) namedSkillKeys.add(skill.toLowerCase());
          return matched;
        });
      }
      roleRecords.push({
        entryId: entry.id,
        isCurrent: status === "current",
        monthInterval,
        namedSkillKeys,
      });
      roleSpans.push({
        entryId: entry.id,
        title: entry.title,
        subtitle: entry.subtitle,
        dateRange: entry.dateRange,
        startDate: entry.startDate,
        endDate: entry.endDate,
        isCurrent: entry.isCurrent,
        status,
        duration,
        ...(namedSkills !== undefined ? { namedSkills } : {}),
      });
    }
  }

  let datedSkillSpans: DraftTimelineSkillSpan[] | undefined;
  if (draftSkills.length > 0) {
    const totalDatedRoles = roleRecords.filter(
      (record) => record.monthInterval !== null,
    ).length;
    datedSkillSpans = [];
    for (const skill of draftSkills) {
      const key = skill.toLowerCase();
      const matching = roleRecords.filter((record) =>
        record.namedSkillKeys.has(key),
      );
      if (matching.length === 0) continue;
      const matchingIntervals = matching
        .map((record) => record.monthInterval)
        .filter(
          (interval): interval is readonly [number, number] =>
            interval !== null,
        );
      const matchingHasCurrent = matching.some(
        (record) => record.monthInterval !== null && record.isCurrent,
      );
      datedSkillSpans.push({
        skill,
        datedSpan: computeNonOverlappingDatedSpan(
          matchingIntervals,
          asOfDate,
          matchingHasCurrent,
        ),
        entryIds: matching.map((record) => record.entryId),
        spansAllDatedRoles:
          totalDatedRoles > 0 && matchingIntervals.length === totalDatedRoles,
      });
    }
  }

  return {
    asOfDate,
    datedNonOverlappingSpan: computeNonOverlappingDatedSpan(
      intervals,
      asOfDate,
      hasCurrentWithInterval,
    ),
    roleSpans,
    ...(datedSkillSpans && datedSkillSpans.length > 0
      ? { datedSkillSpans }
      : {}),
  };
}

export function buildGroundedResumeRewriteModelPayload(
  input: ResumeGenerationInput,
) {
  const asOfDate = new Date().toISOString().slice(0, 10);
  const profileSkills = uniqueSkillsCaseInsensitive([
    ...input.profile.skills,
    ...input.profile.skillGroups.coreSkills,
    ...input.profile.skillGroups.tools,
    ...input.profile.skillGroups.languagesAndFrameworks,
    ...input.profile.skillGroups.highlightedSkills,
  ]);
  return {
    ...(input.resumeText?.trim() ? { baseResumeText: input.resumeText } : {}),
    groundingEvidence: {
      version: 1,
      items: buildResumeGenerationEvidenceCatalog(input),
    },
    careerTimeline: buildCareerTimelineFacts({
      experiences: input.profile.experiences,
      yearsExperience: input.profile.yearsExperience,
      skills: profileSkills,
      asOfDate,
    }),
    asOfDate,
    ...("language" in input
      ? {
          targetLanguage:
            input.language ?? "the language the listing is written in",
        }
      : {}),
    ...("languageFields" in input
      ? { languageFields: input.languageFields }
      : {}),
    targetJob: {
      title: input.job.title,
      company: input.job.company,
      summary: input.job.summary,
      description: compactJobDescriptionForModel(input.job.description),
      responsibilities: input.job.responsibilities,
      minimumQualifications: input.job.minimumQualifications,
      preferredQualifications: input.job.preferredQualifications,
      keySkills: input.job.keySkills,
      keywordSignals: input.job.keywordSignals,
      listingRequestedSkills: collectListingRequestedSkills(input.job),
    },
    ...("currentResume" in input && input.currentResume
      ? {
          currentResume: input.currentResume,
          currentResumeTimeline: buildDraftTimelineFacts(
            input.currentResume.sections,
            asOfDate,
          ),
        }
      : {}),
    ...("researchContext" in input && input.researchContext
      ? { researchContext: input.researchContext }
      : {}),
  };
}

export function parseEvidenceLinkedText(
  value: unknown,
  companionEvidenceRefs?: unknown,
): ParsedEvidenceLinkedText | null {
  const structured =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const text = normalizeNullableText(structured ? structured.text : value);
  if (!text) {
    return null;
  }

  const parsedRefs = EvidenceReferenceListSchema.safeParse(
    structured?.evidenceRefs ?? companionEvidenceRefs,
  );
  const sourceIds = z
    .array(EvidenceReferenceSchema)
    .safeParse(structured?.sourceAchievementIds ?? []);
  const assumption =
    structured?.inferred === false
      ? null
      : normalizeNullableText(structured?.assumption);
  const inferred =
    structured?.inferred === false
      ? false
      : structured?.inferred === true || Boolean(assumption);
  return {
    text,
    evidenceRefs: parsedRefs.success
      ? Array.from(new Set(parsedRefs.data))
      : [],
    inferred,
    assumption,
    jobRef: normalizeNullableText(structured?.jobRef),
    sourceAchievementIds: sourceIds.success
      ? Array.from(new Set(sourceIds.data))
      : [],
  };
}

const MAX_LISTING_REQUESTED_SKILLS = 16;

/**
 * Listing fields the aggressive skills injector may harvest. Structured
 * `keySkills` come first; qualification and skill-prompt prose fill gaps when
 * extraction left those fields as sentences instead of a skill list.
 */
interface ListingRequestedSkillJob {
  location?: string | null;
  keySkills?: readonly string[] | null;
  keywordSignals?: readonly { kind: string; label: string }[] | null;
  minimumQualifications?: readonly string[] | null;
  preferredQualifications?: readonly string[] | null;
  responsibilities?: readonly string[] | null;
  description?: string | null;
  summary?: string | null;
  /** The job title and employer name are names, not skills the job asks for. */
  title?: string | null;
  company?: string | null;
}

function listingTextMentions(text: string, phrase: string): boolean {
  const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return (
    escaped.length > 0 &&
    new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "iu").test(text)
  );
}

function stripListingNames(text: string, names: readonly string[]): string {
  return names.reduce((current, name) => current.split(name).join(" "), text);
}

const LISTING_SKILL_PROMPT_PATTERN =
  /\b(?:experience (?:with|in|using)|proficien(?:t|cy) (?:in|with)|familiar(?:ity)? with|knowledge of|skilled (?:in|with)|expertise (?:in|with)|hands-?on (?:with|in)|work(?:s|ed|ing)? (?:with|knowledge of)|written (?:in|with)|pipelines? (?:in|with|using)|must (?:have|know)|(?:required|preferred)\s*:?|(?:including|such as)|(?:tech(?:nology)? stack|stack)\s*:?)\s+([^.;:\n]+)/giu;

const LISTING_SKILL_TITLE_CASE_PATTERN =
  /\b(?:C(?:\+\+|#)|F#|\.[A-Za-z][A-Za-z0-9+#.]{1,}|[A-Z][A-Za-z0-9+#.]*(?:[+\-/.][A-Za-z0-9+#.]+)*)(?:\b(?![+#])|(?<=[+#]))/g;

const LISTING_SKILL_SHORT_TECH = new Set(["go", "qt", "c#", "f#", "c++"]);

const LISTING_SKILL_HR_ACRONYMS = new Set([
  "eeo",
  "pto",
  "usa",
  "usd",
  "uk",
  "eu",
  "nyc",
  "ceo",
  "cto",
  "vp",
  "hr",
  "nda",
  "doe",
  "tbd",
]);

const LISTING_SKILL_FLUFF_TOKENS = new Set([
  "a",
  "an",
  "and",
  "or",
  "the",
  "of",
  "in",
  "on",
  "to",
  "for",
  "with",
  "using",
  "via",
  "as",
  "at",
  "by",
  "from",
  "strong",
  "excellent",
  "outstanding",
  "proven",
  "evidence",
  "practical",
  "required",
  "preferred",
  "plus",
  "etc",
  "including",
  "such",
  "both",
  "either",
  "across",
  "within",
  "years",
  "year",
  "yrs",
  "yr",
  "bachelor",
  "bachelors",
  "master",
  "masters",
  "degree",
  "diploma",
  "phd",
  "doctorate",
  "equivalent",
  "related",
  "field",
  "ability",
  "abilities",
  "able",
  "must",
  "have",
  "has",
  "communication",
  "communications",
  "clear",
  "teamwork",
  "collaboration",
  "collaborative",
  "leadership",
  "stakeholder",
  "stakeholders",
  "ownership",
  "delivery",
  "problem",
  "solving",
  "attention",
  "detail",
  "self",
  "motivated",
  "fast",
  "paced",
  "equal",
  "opportunity",
  "benefits",
  "salary",
  "visa",
  "sponsorship",
  "clearance",
  "education",
  "university",
  "college",
  "environment",
  "passionate",
  "passion",
  "understanding",
  "track",
  "record",
  "background",
  "experience",
  "experiences",
  "knowledge",
  "skills",
  "skill",
  "work",
  "working",
  "authorization",
  "authorized",
  "deep",
  "solid",
  "hands",
  "minimum",
  "bonus",
  "nice",
  "candidate",
  "candidates",
  "team",
  "teams",
  "people",
  "customer",
  "customers",
  "business",
  "role",
  "position",
  "job",
  "our",
  "we",
  "you",
  "your",
  "english",
  "written",
  "verbal",
  "oral",
  "demonstrated",
  "own",
  "owning",
  "roadmap",
  "product",
  "design",
  "systems",
  "workflow",
  "platform",
  "cloud",
  "computer",
  "science",
  "engineering",
  "engineer",
  "developer",
  "software",
  "professional",
  "proficient",
  "proficiency",
  "expertise",
  "exposure",
  "fluency",
  "fluent",
  "competency",
  "competence",
  "familiarity",
  "familiar",
  "responsibility",
  "responsibilities",
  "qualification",
  "qualifications",
  "requirement",
  "requirements",
  "daily",
  "weekly",
  "monthly",
  "quarterly",
]);

// Verbs and bare nouns that title-case harvest must not treat as skills
// ("Build pipelines…", "Services written in Go"). They are not affix fluff:
// stripping them would turn "Amazon Web Services" into "Amazon Web".
const LISTING_SKILL_STANDALONE_REJECT = new Set([
  "build",
  "built",
  "building",
  "service",
  "services",
  "certified",
  "certification",
  "certificate",
  "architect",
  "solutions",
]);

function isRejectedListingSkillToken(token: string): boolean {
  return (
    LISTING_SKILL_FLUFF_TOKENS.has(token) ||
    LISTING_SKILL_STANDALONE_REJECT.has(token)
  );
}

function listingSkillTokenKey(token: string): string {
  return token.toLowerCase().replace(/[^a-z0-9+#.]+/gu, "");
}

function stripListingSkillFluffAffixes(phrase: string): string {
  const tokens = phrase.split(/[\s,]+/u).filter(Boolean);
  while (tokens.length > 0) {
    const key = listingSkillTokenKey(tokens[0] ?? "");
    if (key.length < 2 || LISTING_SKILL_FLUFF_TOKENS.has(key)) {
      tokens.shift();
      continue;
    }
    break;
  }
  while (tokens.length > 0) {
    const key = listingSkillTokenKey(tokens[tokens.length - 1] ?? "");
    if (key.length < 2 || LISTING_SKILL_FLUFF_TOKENS.has(key)) {
      tokens.pop();
      continue;
    }
    break;
  }
  return tokens.join(" ");
}

function uniqueListingSkillNames(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) {
      continue;
    }
    const key = canonicalSkillPhrase(trimmed) || trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

function splitListingSkillList(tail: string): string[] {
  return tail
    .split(/\s*(?:,|;|\band\b|\bor\b)\s*/iu)
    .map((part) =>
      part
        .replace(/^(?:and|or|plus)\s+/iu, "")
        .replace(/^[:\-–—]\s*/u, "")
        .replace(/[.)]+$/u, "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter((part) => part.length >= 2 && part.length <= 48);
}

function isInjectableListingSkillName(phrase: string): boolean {
  const trimmed = phrase.trim();
  return (
    looksLikeListingTechnology(trimmed, { fromPrompt: false }) ||
    looksLikeCompoundListingProductName(trimmed)
  );
}

function looksLikeCompoundListingProductName(phrase: string): boolean {
  const trimmed = phrase
    .replace(/^[^A-Za-z0-9+#.]+|[^A-Za-z0-9+#.]+$/gu, "")
    .trim();
  if (trimmed.length < 4 || trimmed.length > 48) {
    return false;
  }
  const tokens = trimmed.split(/[\s,]+/u).filter(Boolean);
  if (tokens.length < 2 || tokens.length > 4) {
    return false;
  }
  const content = tokens.filter((token) => {
    const key = listingSkillTokenKey(token);
    return key.length >= 2 && !LISTING_SKILL_FLUFF_TOKENS.has(key);
  });
  if (content.length < 2) {
    return false;
  }
  return content.every((token) => {
    if (LISTING_SKILL_SHORT_TECH.has(listingSkillTokenKey(token))) {
      return true;
    }
    return /^(?:[A-Z]{2,6}|[A-Z][A-Za-z0-9+#.]*)$/u.test(token);
  });
}

function looksLikeListingTechnology(
  phrase: string,
  options: { fromPrompt: boolean },
): boolean {
  const trimmed = phrase
    .replace(/^[^A-Za-z0-9+#.]+|[^A-Za-z0-9+#.]+$/gu, "")
    .trim();
  if (trimmed.length < 2 || trimmed.length > 48) {
    return false;
  }
  if (/\d/u.test(trimmed) && /\byears?\b/iu.test(trimmed)) {
    return false;
  }

  if (
    !/\s/u.test(trimmed) &&
    trimmed.includes("-") &&
    !/[+#./]/u.test(trimmed)
  ) {
    const parts = trimmed.split("-").filter(Boolean);
    return parts.some((part) =>
      looksLikeListingTechnology(part, { fromPrompt: false }),
    );
  }

  const tokens = trimmed.split(/[\s,]+/u).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 4) {
    return false;
  }
  const lowerTokens = tokens.map((token) =>
    token.toLowerCase().replace(/[^a-z0-9+#.]+/gu, ""),
  );
  if (
    lowerTokens.every(
      (token) => isRejectedListingSkillToken(token) || token.length < 2,
    )
  ) {
    return false;
  }
  if (/[+#]/u.test(trimmed) || /\./u.test(trimmed) || /\//u.test(trimmed)) {
    return true;
  }
  if (tokens.length === 1 && /[A-Z][a-z]+[A-Z]/u.test(trimmed)) {
    return true;
  }
  if (tokens.length === 1) {
    const token = tokens[0] ?? "";
    const lower = token.toLowerCase();
    if (isRejectedListingSkillToken(lower)) {
      return false;
    }
    if (LISTING_SKILL_SHORT_TECH.has(listingSkillTokenKey(token))) {
      return true;
    }
    if (/^[A-Z]{2,6}$/u.test(token)) {
      return !LISTING_SKILL_HR_ACRONYMS.has(lower);
    }
    return /^[A-Z][A-Za-z0-9+#.]{2,}$/u.test(token);
  }
  if (options.fromPrompt) {
    return isInjectableListingSkillName(trimmed);
  }
  return tokens.every((token) =>
    looksLikeListingTechnology(token, { fromPrompt: false }),
  );
}

function collectPromptCapturedListingSkills(
  lines: readonly string[],
): string[] {
  const captured: string[] = [];
  for (const line of lines) {
    const matches = line.matchAll(LISTING_SKILL_PROMPT_PATTERN);
    for (const match of matches) {
      const tail = match[1];
      if (!tail) {
        continue;
      }
      for (const phrase of splitListingSkillList(tail)) {
        const stripped = stripListingSkillFluffAffixes(phrase);
        if (stripped && isInjectableListingSkillName(stripped)) {
          captured.push(stripped);
        }
      }
    }
  }
  return captured;
}

function collectTitleCaseListingSkills(lines: readonly string[]): string[] {
  const captured: string[] = [];
  for (const line of lines) {
    for (const match of line.matchAll(LISTING_SKILL_TITLE_CASE_PATTERN)) {
      const token = match[0];
      if (looksLikeListingTechnology(token, { fromPrompt: false })) {
        captured.push(token);
      }
    }
  }
  return captured;
}

/**
 * Technologies the listing itself asks for, including ones that only appear
 * in qualification prose rather than the structured `keySkills` array.
 * Bounded and de-duplicated so screening can see the job's stack without
 * scraping company boilerplate into the skills section.
 */
export function collectListingRequestedSkills(
  job: ListingRequestedSkillJob,
): string[] {
  const structured = [
    ...(job.keySkills ?? []),
    ...(job.keywordSignals ?? [])
      .filter((signal) => signal.kind === "skill" || signal.kind === "tool")
      .map((signal) => signal.label),
  ];
  const qualificationLines = [
    ...(job.minimumQualifications ?? []),
    ...(job.preferredQualifications ?? []),
  ];
  const skillPromptLines = [
    ...qualificationLines,
    ...(job.responsibilities ?? []),
    job.summary ?? "",
    job.description ?? "",
  ].filter((line) => line.trim().length > 0);

  // A page's description repeats the posting title and the employer name
  // ("Full-stack Engineer, Cloud Gardens"). A word that only appears there is
  // a name, not a requested skill, so it never becomes an Aggressive skill.
  const names = [job.title, job.company]
    .map((name) => name?.trim() ?? "")
    .filter((name) => name.length > 0);
  const textWithoutNames = stripListingNames(
    skillPromptLines.join("\n"),
    names,
  );
  const inferred = [
    ...collectPromptCapturedListingSkills(skillPromptLines),
    ...collectTitleCaseListingSkills(qualificationLines),
  ].filter(
    (skill) =>
      !names.some((name) => listingTextMentions(name, skill)) ||
      listingTextMentions(textWithoutNames, skill),
  );

  return uniqueListingSkillNames([...structured, ...inferred])
    .filter(buildResumeSkillContextFilter(job))
    .slice(0, MAX_LISTING_REQUESTED_SKILLS);
}

/**
 * Review and section-regeneration guidance for aggressive drafts. Stating the
 * same bounds as generation keeps a later edit from stripping listing-asked
 * technologies the candidate still has to confirm.
 */
export function describeAggressiveResumeEditPolicy(
  tailoringStrength:
    | "conservative"
    | "balanced"
    | "aggressive"
    | null
    | undefined,
): string | null {
  if (tailoringStrength !== "aggressive") {
    return null;
  }
  return [
    "This draft uses opt-in Aggressive tailoring to help land the first interview, and the candidate reviews and explicitly approves this exact draft before Apply can use it.",
    "Preserve and propose bold, job-specific claims that go meaningfully further than Tailored wherever the candidate's real background provides a credible bridge: adjacent skills, frameworks, libraries, and tools the listing asks for (required or preferred, in responsibilities or qualifications), realistic adjacent responsibilities and implementation details anchored to their real roles, and inferred durations grounded in their real employment timeline.",
    "Mark every line that goes beyond literal saved Profile facts with inferred:true and a concise plain-language assumption note so the candidate can review, edit, or remove assumptions in one pass before approving; never present an inferred claim as verified or write it into their permanent Profile.",
    "Never move the person into an unrelated profession, claim licensed, clinical, or safety-critical duties, give a student or junior a director-level title, copy the hiring company's product or customers into past work, or invent employers, employment dates, past-role titles, degrees, certifications, licenses, team size, leadership, unrelated metrics, or a technology absent from both the saved evidence and the job listing.",
    "Keep every real role with at least one strong bullet, keep the person's real skills and languages alongside the job's, and do not remove a stretch the person chose or lecture them.",
  ].join(" ");
}

const MODEL_JOB_DESCRIPTION_MAX_CHARS = 6_000;
const REQUIREMENT_PARAGRAPH_SIGNAL =
  /\b(responsibilit|requirement|qualification|must have|nice to have|you will|you'll|you have|experience|skills?|proficien|familiar|years|degree|stack|tools?|technolog|what we.re looking for|who you are|about the role|about this role|the role)\b/iu;
const BOILERPLATE_PARAGRAPH_SIGNAL =
  /\b(equal opportunity|equal employment|discriminat|accommodation|privacy|cookie|benefits? (?:include|package)|401\(k\)|dental|vision insurance|paid time off|pto\b|unlimited vacation|about (?:us|the company)|our mission|we are a|founded in|backed by|series [a-f]\b|valuation)/iu;

/**
 * Keeps a long listing body inside a budget the model handles well, and keeps
 * the right parts: the paragraphs that describe the work and its requirements
 * stay, company boilerplate and benefits go first. Order is preserved so the
 * model still reads a coherent listing. Short bodies pass through untouched.
 */
export function compactJobDescriptionForModel(
  description: string,
  maxChars: number = MODEL_JOB_DESCRIPTION_MAX_CHARS,
): string {
  if (description.length <= maxChars) {
    return description;
  }
  const paragraphs = description
    .split(/\n{2,}|\n(?=• )/u)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const ranked = paragraphs.map((text, index) => ({
    index,
    text,
    priority: REQUIREMENT_PARAGRAPH_SIGNAL.test(text)
      ? 0
      : BOILERPLATE_PARAGRAPH_SIGNAL.test(text)
        ? 2
        : 1,
  }));
  const kept = new Set<number>();
  let used = 0;
  for (const priority of [0, 1, 2]) {
    for (const entry of ranked) {
      if (entry.priority !== priority) {
        continue;
      }
      const cost = entry.text.length + 2;
      if (used + cost > maxChars) {
        continue;
      }
      kept.add(entry.index);
      used += cost;
    }
  }
  const compacted = ranked
    .filter((entry) => kept.has(entry.index))
    .map((entry) => entry.text)
    .join("\n\n");
  return compacted.length > 0
    ? compacted
    : description.slice(0, maxChars).trimEnd();
}
