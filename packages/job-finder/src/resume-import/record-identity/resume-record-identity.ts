import { isObject } from "../field-evidence/resume-import-text-values";
import { splitRoleTitleAndEmployer } from "./resume-role-title";

import {
  normalizeRecordDate,
  normalizeRecordEndDate,
} from "./resume-record-dates";
import {
  normalizeRecordText,
  fieldsCompatible,
  fieldsMatch,
  countTruthyFields,
} from "./resume-record-comparison";
export { areEquivalentEducationRecords } from "../field-evidence/resume-education-record-identity";
export { scoreEducationRecordCompleteness } from "../field-evidence/resume-education-record-identity";

export { canonicalizeRecordDateText } from "./resume-record-dates";

/** A delivery-format label does not make a second copy of a certificate. */
export function areEquivalentCertificationReadings(
  left: unknown,
  right: unknown,
): boolean {
  if (!isObject(left) || !isObject(right)) return false;
  const name = (record: Record<string, unknown>) =>
    normalizeRecordText(
      typeof record.name === "string"
        ? record.name.replace(
            /\s+\((?:(?:online|virtual|in-person|self-paced)\s+)?(?:course|training)\)$/i,
            "",
          )
        : null,
    );
  const leftName = name(left);
  const leftIssuer = normalizeRecordText(left.issuer);
  const rightIssuer = normalizeRecordText(right.issuer);
  return Boolean(
    leftName &&
    leftName === name(right) &&
    (!leftIssuer || !rightIssuer || leftIssuer === rightIssuer) &&
    fieldsCompatible(
      normalizeRecordDate(left.issueDate),
      normalizeRecordDate(right.issueDate),
      "date",
    ),
  );
}

function companyMatchesWithLocationSuffix(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  leftLocation: string,
  rightLocation: string,
): boolean {
  if (leftLocation && rightLocation && leftLocation !== rightLocation) {
    return false;
  }
  const locations = [leftLocation, rightLocation].filter(Boolean);
  if (locations.length === 0) return false;

  const matches = (company: unknown, otherCompany: unknown) => {
    if (typeof company !== "string") return false;
    const expected = normalizeRecordText(otherCompany);
    if (!expected) return false;
    const parts = company.split(",");
    for (let index = 1; index < parts.length; index += 1) {
      const employer = normalizeRecordText(parts.slice(0, index).join(","));
      const suffix = normalizeRecordText(parts.slice(index).join(","));
      if (employer === expected && locations.includes(suffix)) return true;
    }
    return false;
  };
  return (
    matches(left.companyName, right.companyName) ||
    matches(right.companyName, left.companyName)
  );
}

export function areEquivalentExperienceRecords(
  left: unknown,
  right: unknown,
): boolean {
  if (!isObject(left) || !isObject(right)) {
    return false;
  }

  const roleParts = (record: Record<string, unknown>) => {
    const rawTitle = typeof record.title === "string" ? record.title : "";
    const companyName =
      typeof record.companyName === "string" ? record.companyName.trim() : "";
    const split = companyName
      ? { title: rawTitle, companyName }
      : splitRoleTitleAndEmployer(rawTitle);
    return {
      company: normalizeRecordText(split.companyName),
      title: normalizeRecordText(split.title),
      hasSpecialty: split.title.includes(","),
    };
  };
  const leftRole = roleParts(left);
  const rightRole = roleParts(right);
  const leftCompany = leftRole.company;
  const rightCompany = rightRole.company;
  const leftTitle = leftRole.title;
  const rightTitle = rightRole.title;
  const leftLocation = normalizeRecordText(left.location);
  const rightLocation = normalizeRecordText(right.location);
  const leftStart = normalizeRecordDate(left.startDate);
  const rightStart = normalizeRecordDate(right.startDate);
  const leftEnd = normalizeRecordEndDate(left.endDate, left.isCurrent);
  const rightEnd = normalizeRecordEndDate(right.endDate, right.isCurrent);

  const strongCompany = fieldsMatch(leftCompany, rightCompany);
  const strongTitle = fieldsMatch(leftTitle, rightTitle);
  if ((leftRole.hasSpecialty || rightRole.hasSpecialty) && !strongTitle)
    return false;
  const strongStart = fieldsMatch(leftStart, rightStart);
  const strongEnd = fieldsMatch(leftEnd, rightEnd);
  const strongLocation = fieldsMatch(leftLocation, rightLocation);
  const companyCompatible = fieldsCompatible(leftCompany, rightCompany, "text");
  const titleCompatible = fieldsCompatible(leftTitle, rightTitle, "text");
  const startCompatible = fieldsCompatible(leftStart, rightStart, "date");
  const endCompatible = fieldsCompatible(leftEnd, rightEnd, "date");

  // A role read twice rarely agrees on every field: one reading keeps the
  // title and dates but loses the employer line, the other has the employer
  // and the bullets. Same title, same month, and an employer named on at
  // most one side is the same role, not a second one.
  const employerMissingOnOneSide = !leftCompany || !rightCompany;
  const skeletonOfSameRole =
    strongTitle &&
    employerMissingOnOneSide &&
    (strongStart || (strongEnd && startCompatible));
  // One extraction can keep "Employer, City, Country" in the employer
  // field while the other separates the location. Only a stated exact
  // location suffix plus the same title and complete dates identifies
  // that twin; an arbitrary employer suffix or different office does not.
  const sameDatedRoleWithLocationSuffix =
    strongTitle &&
    strongStart &&
    strongEnd &&
    companyMatchesWithLocationSuffix(left, right, leftLocation, rightLocation);

  return matchesExperienceEvidence({
    strongTitle,
    strongStart,
    companyCompatible,
    strongCompany,
    strongLocation,
    titleCompatible,
    strongEnd,
    startCompatible,
    endCompatible,
    skeletonOfSameRole,
    sameDatedRoleWithLocationSuffix,
  });
}

export function scoreExperienceRecordCompleteness(value: unknown): number {
  if (!isObject(value)) {
    return 0;
  }

  return countTruthyFields([
    value.companyName,
    value.companyUrl,
    value.title,
    value.employmentType,
    value.location,
    value.startDate,
    value.endDate,
    value.isCurrent,
    value.summary,
    value.peopleManagementScope,
    value.ownershipScope,
    value.workMode,
    value.achievements,
    value.skills,
    value.domainTags,
  ]);
}

function matchesExperienceEvidence({
  strongTitle,
  strongStart,
  companyCompatible,
  strongCompany,
  strongLocation,
  titleCompatible,
  strongEnd,
  startCompatible,
  endCompatible,
  skeletonOfSameRole,
  sameDatedRoleWithLocationSuffix,
}: {
  strongTitle: boolean;
  strongStart: boolean;
  companyCompatible: boolean;
  strongCompany: boolean;
  strongLocation: boolean;
  titleCompatible: boolean;
  strongEnd: boolean;
  startCompatible: boolean;
  endCompatible: boolean;
  skeletonOfSameRole: boolean;
  sameDatedRoleWithLocationSuffix: boolean;
}): boolean {
  return (
    (strongTitle &&
      strongStart &&
      companyCompatible &&
      (strongCompany || strongLocation)) ||
    (strongCompany &&
      strongStart &&
      titleCompatible &&
      (strongTitle || strongEnd || strongLocation)) ||
    (strongTitle &&
      strongCompany &&
      (strongStart || strongEnd) &&
      startCompatible &&
      endCompatible) ||
    skeletonOfSameRole ||
    sameDatedRoleWithLocationSuffix
  );
}
