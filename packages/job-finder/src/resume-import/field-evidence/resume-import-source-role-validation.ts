import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  isObject,
  splitImportedSkills,
  toCandidateListValues,
  toStringArray,
} from "../workflow/resume-import-common";

import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  importedRoleWordPattern as roleWordPattern,
  splitRoleTitleAndEmployer,
} from "../record-identity/resume-role-title";
import {
  type SourceLine,
  headingPattern,
  isImportedLocationLine,
  experienceSectionNamePattern,
  containsValue,
  splitImportedRole,
  activityPattern,
  onlyInActivities,
} from "./resume-import-source-lines";
import {
  type SourceRecordValue,
  groundSourceRecord,
} from "./resume-import-source-record-grounding";

function objectiveRolesFromSource(lines: SourceLine[]) {
  return lines
    .filter(
      (line) =>
        (/objective$|target roles$/.test(line.section) ||
          /\b(?:seeking|looking for|target(?:ing)? roles?)\b/i.test(
            line.text,
          )) &&
        !headingPattern.test(line.text),
    )
    .flatMap((line) => {
      const match = line.text.match(
        /(?:seeking|looking for|objective:)\s+(?:an?\s+)?(.+?)(?:\s+(?:roles?|positions?|jobs?|with|where|at)\b|[.!]|$)/i,
      );
      const role = (match?.[1] ?? line.text).trim().replace(/[.!]+$/, "");
      return role
        .split(/\s+(?:or|and)\s+|\s*[/;]\s*/)
        .flatMap((entry) =>
          entry.length <= 80 && roleWordPattern.test(entry)
            ? [{ role: entry.trim(), line }]
            : [],
        );
    });
}

function statedHeaderTitle(lines: SourceLine[]): SourceLine | undefined {
  const header = lines.filter(
    (line) => line.section === "header" && !headingPattern.test(line.text),
  );
  const isTitle = (line: SourceLine) =>
    line.text.length <= 80 &&
    !/@|(?:https?:\/\/|www\.|\b[\w-]+\.(?:com|net|org|io)\b)|^\+?[\d(]|^address:/i.test(
      line.text,
    ) &&
    !isImportedLocationLine(line.text) &&
    !/,.*\d/.test(line.text) &&
    line.text.split(/\s+/).length <= 10 &&
    /\p{L}/u.test(line.text);
  const role = header.find(
    (line) => isTitle(line) && roleWordPattern.test(line.text),
  );
  // A short identity directly under the name can also be a headline, such as
  // a student's field of study. Later contact lines are not title candidates.
  const identity = header[1];
  return role ?? (identity && isTitle(identity) ? identity : undefined);
}

function mostRecentSourceRole(
  lines: SourceLine[],
  candidates: readonly ResumeImportFieldCandidate[],
  bundle: ResumeDocumentBundle | undefined,
  validateCandidate: ValidateSourceCandidate,
) {
  return candidates
    .filter(
      (candidate) =>
        candidate.target.section === "experience" && isObject(candidate.value),
    )
    .flatMap((candidate) => {
      const checked = validateCandidate(candidate, bundle, candidates);
      if (checked.reject || checked.review) return [];
      candidate = checked.candidate;
      if (
        !isObject(candidate.value) ||
        typeof candidate.value.title !== "string"
      )
        return [];
      const role = candidate.value.title;
      const current = candidate.value.isCurrent === true;
      const start =
        typeof candidate.value.startDate === "string"
          ? candidate.value.startDate
          : "";
      const end =
        typeof candidate.value.endDate === "string"
          ? candidate.value.endDate
          : "";
      const date = current ? start || end : end || start;
      const line = lines.find(
        (line) =>
          experienceSectionNamePattern.test(line.section) &&
          !headingPattern.test(line.text) &&
          containsValue(line.text, role),
      );
      return line
        ? [
            {
              role,
              line,
              current,
              date: /^(?:19|20)\d{2}(?:-\d{2})?$/.test(date) ? date : "",
            },
          ]
        : [];
    })
    .sort(
      (left, right) =>
        Number(right.current) - Number(left.current) ||
        right.date.localeCompare(left.date),
    )[0];
}

function sourceIdentifiesLocation(
  title: string,
  lines: SourceLine[],
  records: readonly ResumeImportFieldCandidate[],
): boolean {
  const exact = (line: string) => normalizeText(line) === normalizeText(title);
  const identifiedContactLocation = records.some(
    (record) =>
      record.target.section === "location" &&
      record.target.key === "currentLocation" &&
      typeof record.value === "string" &&
      exact(record.value),
  );
  if (
    lines.some(
      (line, index) =>
        line.section === "header" &&
        line.text.split(/[|·]/).some((part) => exact(part.trim())) &&
        (identifiedContactLocation ||
          (lines[index + 1]?.section === "header" &&
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lines[index + 1]?.text ?? "") &&
            !lines.some(
              (entry) => entry.section !== "header" && exact(entry.text),
            ))),
    )
  )
    return true;
  return lines.some((line, index) => {
    if (!exact(line.text)) return false;
    const previous = lines[index - 1]?.text ?? "";
    if (headingPattern.test(previous) || /^[-*•]/.test(previous)) return false;
    return (
      roleWordPattern.test(previous) ||
      Boolean(splitRoleTitleAndEmployer(previous).companyName) ||
      records.some(
        (record) =>
          record.target.section === "experience" &&
          isObject(record.value) &&
          typeof record.value.title === "string" &&
          !exact(record.value.title) &&
          containsValue(previous, record.value.title),
      )
    );
  });
}

export function validateSourceExperience(
  value: SourceRecordValue,
  candidate: ResumeImportFieldCandidate,
  { lines, bundle, recordCandidates }: SourceValidationEvidence,
  validSkill: (skill: string) => boolean,
) {
  value = groundSourceRecord(value, candidate.target.section, lines);
  const title = typeof value.title === "string" ? value.title : "";
  const split = splitImportedRole(
    title,
    typeof value.companyName === "string" ? value.companyName : null,
    bundle,
  );
  const hasEmployer = Boolean(value.companyName || split.companyName);
  const hasDates =
    value.isCurrent === true ||
    [value.startDate, value.endDate].some(
      (date) => typeof date === "string" && date.trim().length > 0,
    );
  const locationShape = isImportedLocationLine(title);
  const locationEvidence =
    locationShape &&
    ((!hasEmployer && !hasDates) ||
      sourceIdentifiesLocation(title, lines, recordCandidates));
  const review =
    locationShape && !locationEvidence && (!hasEmployer || !hasDates);
  value = {
    ...value,
    title: split.title,
    companyName: value.companyName || split.companyName,
    skills: toStringArray(value.skills)
      .flatMap(splitImportedSkills)
      .filter(validSkill),
  };
  const activityEvidence =
    candidate.visualEvidence?.some((entry) =>
      activityPattern.test(
        (entry.regionHint ?? "").replace(/\s+section\b.*$/i, ""),
      ),
    ) ?? false;
  const reject =
    !/\p{L}/u.test(title) ||
    locationEvidence ||
    headingPattern.test(title) ||
    onlyInActivities(title, lines) ||
    activityEvidence;
  return { value, review, reject };
}

export function validateSourceHeadline(
  candidate: ResumeImportFieldCandidate,
  value: string,
  { lines, bundle, recordCandidates }: SourceValidationEvidence,
  validateCandidate: ValidateSourceCandidate,
) {
  const invalidHeadline = (headline: string) =>
    onlyInActivities(headline, lines) ||
    isImportedLocationLine(headline) ||
    headingPattern.test(headline);
  let reject = invalidHeadline(value);
  value = splitImportedRole(value, null, bundle).title;
  const title = value;
  const derivedFromRole = lines.some(
    (line) =>
      experienceSectionNamePattern.test(line.section) &&
      containsValue(line.text, title),
  );
  const statedHeadline = lines.some(
    (line) =>
      line.section === "header" &&
      normalizeText(line.text) === normalizeText(title),
  );
  const header = statedHeaderTitle(lines);
  if (!reject && !statedHeadline && (header || derivedFromRole)) {
    const preferred = header
      ? { role: header.text, line: header }
      : (objectiveRolesFromSource(lines)[0] ??
        mostRecentSourceRole(
          lines,
          recordCandidates,
          bundle,
          validateCandidate,
        ));
    if (preferred && !invalidHeadline(preferred.role)) {
      value = preferred.role;
      candidate = {
        ...candidate,
        evidenceText: preferred.line.text,
        sourceBlockIds: [preferred.line.blockId],
      };
    }
  }
  reject ||= !/\p{L}/u.test(String(value));
  return { candidate, value, reject };
}

export function validateSourceTargetRoles(
  candidate: ResumeImportFieldCandidate,
  lines: SourceLine[],
  bundle?: ResumeDocumentBundle,
) {
  const objectives = objectiveRolesFromSource(lines);
  const objectiveLines = objectives.map((entry) => entry.line);
  const objectiveRoles = objectives.map((entry) => entry.role);
  const headerRole = statedHeaderTitle(lines);
  const value =
    objectiveRoles.length > 0
      ? objectiveRoles
      : headerRole
        ? [headerRole.text]
        : toCandidateListValues(candidate)
            .filter(
              (role) =>
                /\p{L}/u.test(role) &&
                !onlyInActivities(role, lines) &&
                !isImportedLocationLine(role) &&
                !headingPattern.test(role),
            )
            .map((role) => splitImportedRole(role, null, bundle).title);
  if (objectiveRoles.length > 0)
    candidate = {
      ...candidate,
      evidenceText: objectiveLines.map((line) => line.text).join(" "),
      sourceBlockIds: objectiveLines.map((line) => line.blockId),
    };
  const reject = value.length === 0;
  return { candidate, value, reject };
}

type SourceValidationEvidence = {
  lines: SourceLine[];
  bundle: ResumeDocumentBundle | undefined;
  recordCandidates: readonly ResumeImportFieldCandidate[];
};

type ValidateSourceCandidate = (
  candidate: ResumeImportFieldCandidate,
  bundle?: ResumeDocumentBundle,
  recordCandidates?: readonly ResumeImportFieldCandidate[],
) => {
  candidate: ResumeImportFieldCandidate;
  reject: boolean;
  review: boolean;
};
