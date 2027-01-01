import { projectSectionAliases } from "../constants";
import {
  cleanLine,
  extractFirstUrl,
  findSectionBodyLinesByAliases,
  isBulletLine,
  splitInlineBulletLine,
  splitLines,
  stripBulletPrefix,
  uniqueStrings,
} from "../utils";
import { inferSkills } from "../resume-parser-skills";

const projectRolePattern =
  /\b(?:engineer|developer|designer|manager|director|analyst|consultant|specialist|architect|lead|owner|maintainer|founder|contributor)\b/i;

function isProjectRoleLine(value: string): boolean {
  const cleaned = cleanLine(value);
  return (
    cleaned.length > 0 &&
    cleaned.length <= 72 &&
    projectRolePattern.test(cleaned) &&
    !/[.!?;:]$/.test(cleaned)
  );
}

function isProjectBulletLine(value: string): boolean {
  return isBulletLine(value);
}

function isLikelyProjectHeadingLine(value: string): boolean {
  // Bullet-prefixed lines are project detail candidates. Treating a detail
  // bullet such as "Accessibility improvements" as a new project heading
  // would split one project's bullet list whenever another bullet follows.
  if (isProjectBulletLine(value)) {
    return false;
  }

  const cleaned = cleanLine(value);

  if (
    !cleaned ||
    cleaned.length > 72 ||
    /^(?:technologies|technology|tools|skills|url|repository)\s*:/i.test(
      cleaned,
    ) ||
    /^https?:\/\//i.test(cleaned) ||
    /[.!?;:]$/.test(cleaned)
  ) {
    return false;
  }

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 8) {
    return false;
  }

  // Unbulleted detail prose usually starts with a delivery verb. Keeping
  // those lines out of the heading candidates lets a later title followed by
  // bullets become a new project without relying on project names.
  return !/^(?:added|built|created|delivered|designed|developed|documented|fixed|implemented|improved|led|managed|maintained|reduced|wrote|supported|tested|used|worked|contributed|collaborated)\b/i.test(
    cleaned,
  );
}

function isProjectHeadingStart(
  lines: readonly string[],
  index: number,
): boolean {
  const line = lines[index] ?? "";
  const nextLine = lines[index + 1] ?? "";

  if (!isLikelyProjectHeadingLine(line)) {
    return false;
  }

  return (
    isProjectBulletLine(nextLine) ||
    isProjectRoleLine(nextLine) ||
    /^https?:\/\//i.test(cleanLine(nextLine)) ||
    /^(?:technologies|technology|tools|skills)\s*:/i.test(cleanLine(nextLine))
  );
}

export function inferProjects(resumeText: string) {
  const lines = findSectionBodyLinesByAliases(
    splitLines(resumeText),
    projectSectionAliases,
  ).flatMap((line) => splitInlineBulletLine(line));
  const projects: Array<{
    name: string | null;
    projectType: string | null;
    summary: string | null;
    role: string | null;
    skills: string[];
    outcome: string | null;
    projectUrl: string | null;
    repositoryUrl: string | null;
    caseStudyUrl: string | null;
  }> = [];

  let index = 0;
  while (index < lines.length) {
    const name = stripBulletPrefix(cleanLine(lines[index] ?? ""));
    if (!name || /^https?:\/\//i.test(name)) {
      index += 1;
      continue;
    }

    const role = isProjectRoleLine(lines[index + 1] ?? "")
      ? cleanLine(lines[index + 1] ?? "")
      : null;
    let cursor = index + (role ? 2 : 1);
    const detailLines: string[] = [];
    let projectUrl: string | null = null;

    while (cursor < lines.length) {
      const line = cleanLine(lines[cursor] ?? "");
      if (/^https?:\/\//i.test(line)) {
        projectUrl = extractFirstUrl(line, /https?:\/\/[^\s]+/i);
        cursor += 1;
        continue;
      }

      if (
        (detailLines.length > 0 || projectUrl) &&
        isProjectHeadingStart(lines, cursor)
      ) {
        break;
      }

      detailLines.push(stripBulletPrefix(line));
      cursor += 1;
    }

    const combinedText = [name, role ?? "", ...detailLines].join("\n");
    const repositoryUrl = /github\.com|gitlab\.com|bitbucket\.org/i.test(
      projectUrl ?? "",
    )
      ? projectUrl
      : null;

    projects.push({
      name,
      projectType: null,
      summary: cleanLine(detailLines.join(" ")) || null,
      role,
      skills: uniqueStrings([
        ...inferSkills(combinedText, []),
        ...detailLines
          .filter((line) =>
            /^(?:technologies|technology|tools|skills)\s*:/i.test(line),
          )
          .flatMap((line) =>
            line
              .replace(/^[^:]+:\s*/, "")
              .split(/[,;|]/)
              .map(cleanLine),
          ),
      ]),
      outcome:
        detailLines.find((line) => /\b\d+(?:\.\d+)?\s*%|\b\d+\+/i.test(line)) ??
        null,
      projectUrl: repositoryUrl ? null : projectUrl,
      repositoryUrl,
      caseStudyUrl: null,
    });
    index = Math.max(cursor, index + 1);
  }

  return projects;
}
