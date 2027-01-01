import type { CandidateProfile } from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";

export function joinCompact(
  parts: ReadonlyArray<string | null | undefined>,
  separator: string,
): string | null {
  const values = parts.filter((value): value is string =>
    Boolean(value && value.trim()),
  );
  return values.length > 0 ? values.join(separator) : null;
}

/** "BA (Hons) Graphic Design" already names its field; it is not repeated. */
export function formatDegreeLine(
  degree: string | null | undefined,
  fieldOfStudy: string | null | undefined,
): string | null {
  const field = fieldOfStudy?.trim() ?? "";
  const named =
    field.length > 0 &&
    (degree ?? "").toLowerCase().includes(field.toLowerCase());
  return joinCompact([degree, named ? null : field], ", ");
}

function normalizeUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed || null;
}

export function pickProjectLink(
  project: CandidateProfile["projects"][number] | null | undefined,
): string | null {
  return (
    normalizeUrl(project?.caseStudyUrl) ??
    normalizeUrl(project?.projectUrl) ??
    normalizeUrl(project?.repositoryUrl)
  );
}

export function formatProjectSummary(input: {
  summary: string | null | undefined;
  outcome: string | null | undefined;
  skills: readonly string[] | undefined;
}): string | null {
  return joinCompact(
    [
      input.summary?.trim(),
      input.outcome?.trim(),
      input.skills && input.skills.length > 0
        ? uniqueStrings(input.skills).join(", ")
        : null,
    ],
    "\n",
  );
}
