import {
  resolveRoleInterval,
  computeNonOverlappingDatedSpan,
  uniqueSkillsCaseInsensitive,
  skillAppearsInRoleText,
  resolveRoleStatus,
} from "./timeline-intervals";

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
