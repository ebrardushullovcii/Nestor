import { dateRangePattern, experienceSectionAliases } from "../constants";
import {
  cleanLine,
  findAllSectionBodiesByAliases,
  isBulletLine,
  normalizeLocationLabel,
  splitLines,
  stripBulletPrefix,
  uniqueStrings,
} from "../utils";
import {
  MAX_EXPERIENCE_ACHIEVEMENTS,
  type ResumeExperienceWorkMode,
  inferWorkModesFromText,
  inferExperienceSkills,
  inferExperienceEmploymentType,
} from "./experience-role-evidence";
import {
  roleTitlePattern,
  looksLikeRoleTitle,
  cleanCompanyName,
  isStandaloneTitle,
  looksLikeCompanyHeader,
  normalizeHeadlineText,
  normalizeExperienceSectionLines,
} from "./experience-header-text";
import {
  isCompanyMarkerLine,
  parseCompanyMarker,
} from "./experience-company-markers";
import {
  parseExperienceHeader,
  splitExperienceBlocks,
  parseStackedExperienceHeader,
} from "./experience-header-parsing";

function mergeWrappedDetailLines(lines: readonly string[]): string[] {
  const merged: string[] = [];

  for (const line of lines) {
    const cleaned = cleanLine(stripBulletPrefix(line));

    if (!cleaned) {
      continue;
    }

    const isBullet = isBulletLine(line);

    if (isBullet || merged.length === 0) {
      merged.push(cleaned);
      continue;
    }

    merged[merged.length - 1] = cleanLine(
      `${merged[merged.length - 1]} ${cleaned}`,
    );
  }

  return merged;
}

// "Lisbon, Portugal", "Remote", "Berlin, Germany · Hybrid": a line that names
// only a place. Under a role's dates it is the role's location, never its
// summary; as a summary it reached the tailored resume as "Lisbon, Portugal".
const LOCATION_ONLY_LINE_PATTERN =
  /^(?:(?:remote|hybrid|on-?site)|[\p{L}][\p{L}\s.'’-]{1,30}(?:,\s*[\p{L}][\p{L}\s.'’-]{1,30}){1,2}(?:\s*(?:[·|/•-]|\(|,)\s*(?:remote|hybrid|on-?site)\)?)?)$/iu;

const COMPANY_ENTITY_HINT_PATTERN =
  /\b(?:inc|llc|l\.l\.c|ltd|gmbh|ag|se|sa|bv|nv|plc|corp|corporation|company|group|labs|systems|studio|studios|technologies|solutions|consulting|services|holdings|partners|interactive|analytics|ventures)\b\.?/i;

export function isLocationOnlyLine(line: string): boolean {
  const trimmed = stripBulletPrefix(cleanLine(line));
  return (
    trimmed.length > 0 &&
    trimmed.length <= 80 &&
    !roleTitlePattern.test(trimmed) &&
    !COMPANY_ENTITY_HINT_PATTERN.test(trimmed.split(",")[0] ?? "") &&
    trimmed.split(/\s+/u).length <= 6 &&
    LOCATION_ONLY_LINE_PATTERN.test(trimmed)
  );
}

function inferUndatedExperienceEntries(
  lines: readonly string[],
  resumeText: string,
) {
  const entries: Array<{
    companyName: string | null;
    companyUrl: null;
    title: string | null;
    employmentType: null;
    location: string | null;
    workMode: ResumeExperienceWorkMode[];
    startDate: null;
    endDate: null;
    isCurrent: false;
    summary: string | null;
    achievements: string[];
    skills: string[];
    domainTags: string[];
    peopleManagementScope: null;
    ownershipScope: null;
  }> = [];

  for (let index = 0; index < lines.length - 1; index += 1) {
    const companyLine = cleanLine(lines[index] ?? "");
    const titleLine = cleanLine(lines[index + 1] ?? "");

    if (!companyLine || !titleLine) {
      continue;
    }

    if (
      isLocationOnlyLine(companyLine) ||
      isBulletLine(companyLine) ||
      isBulletLine(titleLine) ||
      looksLikeRoleTitle(companyLine) ||
      !looksLikeRoleTitle(titleLine)
    ) {
      continue;
    }

    const detailLines: string[] = [];
    let detailIndex = index + 2;

    while (detailIndex < lines.length) {
      const detailLine = cleanLine(lines[detailIndex] ?? "");

      if (
        !detailLine ||
        (isStandaloneTitle(detailLine) && detailLines.length > 0)
      ) {
        break;
      }

      if (
        looksLikeCompanyHeader(detailLine) &&
        looksLikeRoleTitle(cleanLine(lines[detailIndex + 1] ?? ""))
      ) {
        break;
      }

      detailLines.push(detailLine);
      detailIndex += 1;
    }

    entries.push({
      companyName: companyLine,
      companyUrl: null,
      title: normalizeHeadlineText(titleLine) || null,
      employmentType: null,
      location: null,
      workMode: inferWorkModesFromText(
        [companyLine, titleLine, ...detailLines].join("\n"),
      ),
      startDate: null,
      endDate: null,
      isCurrent: false,
      summary:
        detailLines[0] !== undefined && !isLocationOnlyLine(detailLines[0])
          ? detailLines[0]
          : null,
      achievements: uniqueStrings(
        detailLines
          .slice(1)
          .filter((line) => line.length >= 24)
          .slice(0, MAX_EXPERIENCE_ACHIEVEMENTS),
      ),
      skills: inferExperienceSkills(
        [companyLine, titleLine, ...detailLines].join("\n"),
        resumeText,
      ),
      domainTags: [],
      peopleManagementScope: null,
      ownershipScope: null,
    });

    index = Math.max(index, detailIndex - 1);
  }

  return entries;
}

export function inferExperienceEntries(resumeText: string) {
  const experienceSections = findAllSectionBodiesByAliases(
    splitLines(resumeText),
    experienceSectionAliases,
  );
  const datedEntries = experienceSections.flatMap((section) => {
    const sectionLines = normalizeExperienceSectionLines(section.lines);
    let previousCompanyContext: {
      companyName: string | null;
      location: string | null;
    } | null = null;

    return splitExperienceBlocks(sectionLines)
      .map((block) => {
        const companyContext = isCompanyMarkerLine(block[0] ?? "")
          ? parseCompanyMarker(block[0] ?? "")
          : null;
        const normalizedBlock = block
          .map((line) => cleanLine(line))
          .filter(Boolean);
        const dateSearchStart = companyContext ? 1 : 0;
        const relativeDateIndex = normalizedBlock
          .slice(dateSearchStart)
          .findIndex((line) => dateRangePattern.test(line));
        const dateLineIndex =
          relativeDateIndex === -1 ? -1 : dateSearchStart + relativeDateIndex;
        const dateLine =
          dateLineIndex === -1
            ? companyContext
              ? (normalizedBlock[1] ?? "")
              : (normalizedBlock[0] ?? "")
            : (normalizedBlock[dateLineIndex] ?? "");
        const headerContextLines = normalizedBlock.slice(
          0,
          dateLineIndex === -1 ? 1 : dateLineIndex,
        );
        const nonMarkerHeaderLine =
          [...headerContextLines]
            .reverse()
            .find((line) => !isCompanyMarkerLine(line)) ?? null;
        const headerLine = companyContext
          ? (nonMarkerHeaderLine ?? dateLine)
          : cleanLine(headerContextLines.join(" - ")) ||
            (normalizedBlock[0] ?? "");
        const parsedHeader =
          parseStackedExperienceHeader(headerContextLines, dateLine) ??
          parseExperienceHeader(headerLine, dateLine, companyContext);
        const header = {
          ...parsedHeader,
          companyName:
            parsedHeader.companyName ??
            previousCompanyContext?.companyName ??
            null,
          location:
            parsedHeader.location ??
            (!parsedHeader.companyName
              ? previousCompanyContext?.location
              : null) ??
            null,
        };
        if (header.companyName) {
          previousCompanyContext = {
            companyName: header.companyName,
            location: header.location,
          };
        }
        const rawDetailLines = block
          .slice(
            Math.max(
              companyContext ? 2 : 1,
              dateLineIndex === -1
                ? companyContext
                  ? 2
                  : 1
                : dateLineIndex + 1,
            ),
          )
          .filter((line) => line.length > 0 && !isCompanyMarkerLine(line));
        const detailLines = mergeWrappedDetailLines(rawDetailLines);
        const firstDetailIsBullet = isBulletLine(rawDetailLines[0] ?? "");
        const firstDetail = detailLines[0] ?? null;
        const firstDetailIsLocation =
          firstDetail !== null &&
          !firstDetailIsBullet &&
          isLocationOnlyLine(firstDetail);
        const summaryLine =
          !firstDetailIsBullet && !firstDetailIsLocation ? firstDetail : null;
        const achievementLines =
          summaryLine || firstDetailIsLocation
            ? detailLines.slice(1)
            : detailLines;

        return {
          companyName: cleanCompanyName(header.companyName) || null,
          companyUrl: null,
          title: header.title,
          employmentType: inferExperienceEmploymentType(
            section.heading,
            header.title,
          ),
          location:
            header.location ??
            (firstDetailIsLocation
              ? normalizeLocationLabel(firstDetail)
              : null),
          workMode: header.workMode,
          startDate: header.dateRange.startDate,
          endDate: header.dateRange.endDate,
          isCurrent: header.dateRange.isCurrent,
          summary: summaryLine,
          achievements: uniqueStrings(
            achievementLines
              .filter((line) => line.length >= 24)
              .slice(0, MAX_EXPERIENCE_ACHIEVEMENTS),
          ),
          skills: inferExperienceSkills(block.join("\n"), resumeText),
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        };
      })
      .filter(
        (entry) =>
          (entry.title || entry.companyName || entry.summary) &&
          !isLocationOnlyLine(entry.title ?? ""),
      );
  });

  if (datedEntries.length > 0) {
    return datedEntries;
  }

  return experienceSections
    .flatMap((section) =>
      inferUndatedExperienceEntries(
        normalizeExperienceSectionLines(section.lines),
        resumeText,
      ).map((entry) => ({
        ...entry,
        employmentType: inferExperienceEmploymentType(
          section.heading,
          entry.title,
        ),
      })),
    )
    .filter((entry) => entry.title || entry.companyName || entry.summary);
}
