import {
  resolveRoleInterval,
  computeNonOverlappingDatedSpan,
  uniqueSkillsCaseInsensitive,
  skillAppearsInRoleText,
  resolveRoleStatus,
} from "./timeline-intervals";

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
    ...input.experiences.flatMap((exp) =>
      exp.isDraft ? [] : (exp.skills ?? []),
    ),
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
