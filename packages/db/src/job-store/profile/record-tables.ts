import type { ProfileRecordCollection } from "@nestor/contracts";

import { column } from "./profile-values";

export interface RecordFields {
  text: readonly string[];
  bool: readonly string[];
  lists: readonly string[];
}
export const RECORD_FIELDS = {
  experiences: {
    text: [
      "companyName",
      "companyUrl",
      "title",
      "employmentType",
      "location",
      "startDate",
      "endDate",
      "summary",
      "peopleManagementScope",
      "ownershipScope",
    ],
    bool: ["isCurrent", "isDraft"],
    lists: ["workMode", "achievements", "skills", "domainTags"],
  },
  education: {
    text: [
      "schoolName",
      "degree",
      "fieldOfStudy",
      "location",
      "startDate",
      "endDate",
      "summary",
    ],
    bool: ["isDraft"],
    lists: [],
  },
  certifications: {
    text: ["name", "issuer", "issueDate", "expiryDate", "credentialUrl"],
    bool: ["isDraft"],
    lists: [],
  },
  links: { text: ["label", "url", "kind"], bool: ["isDraft"], lists: [] },
  projects: {
    text: [
      "name",
      "projectType",
      "summary",
      "role",
      "outcome",
      "projectUrl",
      "repositoryUrl",
      "caseStudyUrl",
    ],
    bool: [],
    lists: ["skills"],
  },
  spokenLanguages: {
    text: ["language", "proficiency", "notes"],
    bool: ["interviewPreference"],
    lists: [],
  },
  proofBank: {
    text: [
      "title",
      "claim",
      "heroMetric",
      "supportingContext",
      "experienceId",
      "employerName",
      "roleTitle",
    ],
    bool: [],
    lists: ["roleFamilies", "projectIds", "linkIds"],
  },
} as const satisfies Record<ProfileRecordCollection, RecordFields>;
export const recordTable = (kind: ProfileRecordCollection) =>
  `profile_${column(kind)}`;
export const PROFILE_RECORDS_SCHEMA = Object.entries(RECORD_FIELDS)
  .map(([kind, spec]) => {
    const name = recordTable(kind as ProfileRecordCollection);
    return `CREATE TABLE IF NOT EXISTS ${name}(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,${spec.text
      .map((key) => `${column(key)} TEXT`)
      .concat(spec.bool.map((key) => `${column(key)} INTEGER`))
      .join(",")});
 CREATE INDEX IF NOT EXISTS ${name}_page ON ${name}(seq,id);
 ${spec.text
   .filter((key) =>
     [
       "title",
       "name",
       "companyName",
       "schoolName",
       "language",
       "kind",
     ].includes(key),
   )
   .map(
     (key) =>
       `CREATE INDEX IF NOT EXISTS ${name}_${column(key)} ON ${name}(${column(key)},seq);`,
   )
   .join("\n")}`;
  })
  .join("\n");
