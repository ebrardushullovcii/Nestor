import { isObject } from "./resume-import-text-values";
import { normalizeRecordDate } from "../record-identity/resume-record-dates";
import {
  normalizeRecordText,
  fieldsMatch,
  fieldsCompatible,
  countTruthyFields,
} from "../record-identity/resume-record-comparison";

export function areEquivalentEducationRecords(
  left: unknown,
  right: unknown,
  sharedSourceEntry = false,
): boolean {
  if (!isObject(left) || !isObject(right)) {
    return false;
  }

  const leftSchool = normalizeRecordText(left.schoolName);
  const rightSchool = normalizeRecordText(right.schoolName);
  const leftDegree = normalizeRecordText(left.degree);
  const rightDegree = normalizeRecordText(right.degree);
  const leftField = normalizeRecordText(left.fieldOfStudy);
  const rightField = normalizeRecordText(right.fieldOfStudy);
  const leftStart = normalizeRecordDate(left.startDate);
  const rightStart = normalizeRecordDate(right.startDate);
  const leftEnd = normalizeRecordDate(left.endDate);
  const rightEnd = normalizeRecordDate(right.endDate);

  const strongSchool = fieldsMatch(leftSchool, rightSchool);
  const strongDegree = fieldsMatch(leftDegree, rightDegree);
  const strongField = fieldsMatch(leftField, rightField);
  const strongStart = fieldsMatch(leftStart, rightStart);
  const strongEnd = fieldsMatch(leftEnd, rightEnd);
  const qualification = (degree: string, field: string) =>
    `${degree} ${field}`
      .replace(/\b(?:in|of|degree|s)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const sameQualification = fieldsMatch(
    qualification(leftDegree, leftField),
    qualification(rightDegree, rightField),
  );
  const degreeCompatible = fieldsCompatible(
    leftDegree,
    rightDegree,
    "substring",
  );
  const fieldCompatible = fieldsCompatible(leftField, rightField, "substring");

  if (
    (!sameQualification && (!degreeCompatible || !fieldCompatible)) ||
    !fieldsCompatible(leftStart, rightStart, "date") ||
    !fieldsCompatible(leftEnd, rightEnd, "date")
  )
    return false;

  // Complementary readings can share only the school: one has a graduation
  // year, the other the qualification. They also need shared source-entry
  // evidence; a school name and missing fields alone remain ambiguous.
  // A reading with the school and dates but no degree or field cannot invent
  // a qualification when it is matched by its dates: a dated stub against a
  // saved full record is the same entry read twice. A degree-only reading and
  // a field-only reading still need shared source evidence (see below).
  const datedStub =
    (!leftDegree && !leftField) || (!rightDegree && !rightField);
  const complementaryReadings = areComplementaryEducationReadings(left, right, {
    sharedSourceEntry,
    strongSchool,
    degreeCompatible,
    fieldCompatible,
    leftStart,
    rightStart,
    leftEnd,
    rightEnd,
    leftDegree,
    rightDegree,
    leftField,
    rightField,
  });
  return (
    complementaryReadings ||
    matchesEducationEvidence({
      strongSchool,
      strongDegree,
      strongField,
      strongStart,
      strongEnd,
      sameQualification,
      degreeCompatible,
      fieldCompatible,
      leftStart,
      rightStart,
      leftEnd,
      rightEnd,
      leftField,
      rightField,
      datedStub,
    })
  );
}

export function scoreEducationRecordCompleteness(value: unknown): number {
  if (!isObject(value)) {
    return 0;
  }

  return countTruthyFields([
    value.schoolName,
    value.degree,
    value.fieldOfStudy,
    value.location,
    value.startDate,
    value.endDate,
    value.summary,
  ]);
}

function areComplementaryEducationReadings(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  {
    sharedSourceEntry,
    strongSchool,
    degreeCompatible,
    fieldCompatible,
    leftStart,
    rightStart,
    leftEnd,
    rightEnd,
    leftDegree,
    rightDegree,
    leftField,
    rightField,
  }: {
    sharedSourceEntry: boolean;
    strongSchool: boolean;
    degreeCompatible: boolean;
    fieldCompatible: boolean;
    leftStart: string;
    rightStart: string;
    leftEnd: string;
    rightEnd: string;
    leftDegree: string;
    rightDegree: string;
    leftField: string;
    rightField: string;
  },
): boolean {
  return (
    sharedSourceEntry &&
    strongSchool &&
    degreeCompatible &&
    fieldCompatible &&
    fieldsCompatible(leftStart, rightStart, "date") &&
    fieldsCompatible(leftEnd, rightEnd, "date") &&
    (!left.location ||
      !right.location ||
      normalizeRecordText(left.location) ===
        normalizeRecordText(right.location)) &&
    Boolean(leftDegree || leftField || leftStart || leftEnd) &&
    Boolean(rightDegree || rightField || rightStart || rightEnd)
  );
}

function matchesEducationEvidence({
  strongSchool,
  strongDegree,
  strongField,
  strongStart,
  strongEnd,
  sameQualification,
  degreeCompatible,
  fieldCompatible,
  leftStart,
  rightStart,
  leftEnd,
  rightEnd,
  leftField,
  rightField,
  datedStub,
}: {
  strongSchool: boolean;
  strongDegree: boolean;
  strongField: boolean;
  strongStart: boolean;
  strongEnd: boolean;
  sameQualification: boolean;
  degreeCompatible: boolean;
  fieldCompatible: boolean;
  leftStart: string;
  rightStart: string;
  leftEnd: string;
  rightEnd: string;
  leftField: string;
  rightField: string;
  datedStub: boolean;
}): boolean {
  return (
    (strongSchool &&
      sameQualification &&
      fieldsCompatible(leftStart, rightStart, "date") &&
      fieldsCompatible(leftEnd, rightEnd, "date")) ||
    (strongSchool &&
      strongDegree &&
      (strongStart || strongEnd || fieldCompatible)) ||
    matchesCompatibleEducationFields({
      strongSchool,
      strongStart,
      strongDegree,
      strongField,
      datedStub,
      degreeCompatible,
      fieldCompatible,
      strongEnd,
    }) ||
    matchesEducationDegreeStub({
      strongSchool,
      strongDegree,
      leftField,
      leftStart,
      leftEnd,
      rightField,
      rightStart,
      rightEnd,
    })
  );
}

function matchesEducationDegreeStub({
  strongSchool,
  strongDegree,
  leftField,
  leftStart,
  leftEnd,
  rightField,
  rightStart,
  rightEnd,
}: {
  strongSchool: boolean;
  strongDegree: boolean;
  leftField: string;
  leftStart: string;
  leftEnd: string;
  rightField: string;
  rightStart: string;
  rightEnd: string;
}): boolean {
  return (
    // A stub of the same degree at the same school (no dates, no field) is
    // the same degree read twice, not a second qualification: both ended up
    // printed on an approved PDF.
    strongSchool &&
    strongDegree &&
    ((!leftField && !leftStart && !leftEnd) ||
      (!rightField && !rightStart && !rightEnd))
  );
}

function matchesCompatibleEducationFields({
  strongSchool,
  strongStart,
  strongDegree,
  strongField,
  datedStub,
  degreeCompatible,
  fieldCompatible,
  strongEnd,
}: {
  strongSchool: boolean;
  strongStart: boolean;
  strongDegree: boolean;
  strongField: boolean;
  datedStub: boolean;
  degreeCompatible: boolean;
  fieldCompatible: boolean;
  strongEnd: boolean;
}): boolean {
  return (
    (strongSchool &&
      strongStart &&
      (strongDegree || strongField || datedStub) &&
      degreeCompatible &&
      fieldCompatible) ||
    (strongSchool &&
      degreeCompatible &&
      fieldCompatible &&
      (strongDegree || strongField || (datedStub && strongEnd)))
  );
}
