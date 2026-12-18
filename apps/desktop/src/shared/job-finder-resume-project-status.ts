import { stripBulletGlyphs } from "./job-finder-resume-narrative";

const PROJECT_TECH_STACK_LINE_PATTERN =
  /^(Skills used|Skills|Tech stack|Stack|Technologies|Tools|Technologien|Kenntnisse|Tecnolog[ií]as|Comp[eé]tences)\s*:\s*(.+)$/iu;
const PROJECT_PROSE_LIST_ITEM_PREFIX_PATTERN =
  /^(?:and|or|which|that|with|for|to|in|from|while|where|when)\s+/iu;
const PROJECT_STATUS_LINE_PATTERN =
  /^(?:(?:status|outcome)\s*:\s*)?(?:live(?:\s+on\s+(?:the\s+)?[\w\s./+-]+|\s+in\s+production)?|in\s+(?:active\s+)?(?:development|progress|production|beta|alpha)|active\s+development|under\s+development|work\s+in\s+progress|shipped(?:\s*[·•|-]\s*v?\d[\w.-]*)?|released(?:\s*[·•|-]?\s*v?\d[\w.-]*)?|launched|published|open[\s-]source|public\s+beta|private\s+beta|beta|alpha|prototype|archived|in\s+maintenance)$/iu;

function looksLikeProjectTechStackLine(
  line: string,
  allowUnlabeled: boolean,
): boolean {
  const cleaned = stripBulletGlyphs(line);
  if (!cleaned) return false;
  if (PROJECT_TECH_STACK_LINE_PATTERN.test(cleaned)) return true;
  if (!allowUnlabeled) return false;
  const withoutTrailingPeriod = cleaned.replace(/\.+$/u, "").trim();
  if (!withoutTrailingPeriod.includes(",")) return false;
  if (
    /[!?]/u.test(withoutTrailingPeriod) ||
    /\.\s+/u.test(withoutTrailingPeriod)
  ) {
    return false;
  }
  const items = withoutTrailingPeriod
    .split(/\s*,\s*/u)
    .map((item) => item.trim())
    .filter(Boolean);
  return (
    items.length >= 2 &&
    items.every(
      (item) =>
        item.length <= 45 &&
        item.split(/\s+/u).length <= 4 &&
        !PROJECT_PROSE_LIST_ITEM_PREFIX_PATTERN.test(item),
    )
  );
}

export function extractProjectStatusFromSummary(
  summary: string | null,
  hasBullets: boolean,
): { status: string | null; summary: string | null } {
  const rawSummary = summary?.trim() ?? "";
  if (!rawSummary) {
    return { status: null, summary };
  }
  const lines = rawSummary
    .split(/\s*\n\s*/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { status: null, summary };
  }
  let techStackLine: string | null = null;
  if (
    lines.length >= 2 &&
    looksLikeProjectTechStackLine(lines[lines.length - 1]!, true)
  ) {
    techStackLine = lines.pop() ?? null;
  }
  if (
    lines.length === 0 ||
    (lines.length === 1 && !hasBullets && !techStackLine)
  ) {
    return { status: null, summary };
  }
  const candidate = stripBulletGlyphs(lines[lines.length - 1]!)
    .replace(/\.+$/u, "")
    .trim();
  if (
    !candidate ||
    candidate.length > 48 ||
    /[!?]/u.test(candidate) ||
    /\.\s+/u.test(candidate) ||
    !PROJECT_STATUS_LINE_PATTERN.test(candidate)
  ) {
    return { status: null, summary };
  }
  const status = candidate.replace(/^(?:status|outcome)\s*:\s*/iu, "").trim();
  if (!status) {
    return { status: null, summary };
  }
  lines.pop();
  if (techStackLine) {
    lines.push(techStackLine);
  }
  return {
    status,
    summary: lines.length > 0 ? lines.join("\n") : null,
  };
}
