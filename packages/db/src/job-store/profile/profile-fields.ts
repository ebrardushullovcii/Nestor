import { ProfileFieldsSchema } from "@nestor/contracts";

import { scalarSchema, type ScalarTable } from "./profile-values";

export const profileFields = Object.keys(ProfileFieldsSchema.shape);
export const PROFILE_TABLE: ScalarTable = {
  name: "profile",
  fields: profileFields,
  booleans: [
    "workEligibility.requiresVisaSponsorship",
    "workEligibility.willingToRelocate",
    "workEligibility.willingToTravel",
    "workEligibility.remoteEligible",
    "applicationFacts.aiScreeningConsent",
  ],
  numbers: ["yearsExperience", "workEligibility.noticePeriodDays"],
  optional: profileFields.filter((key) => {
    const schema =
      ProfileFieldsSchema.shape[key as keyof typeof ProfileFieldsSchema.shape];
    return schema.isOptional() && !schema.isNullable();
  }),
};
export const PROFILE_FIELDS_SCHEMA = [
  scalarSchema(PROFILE_TABLE),
  `
 CREATE TABLE IF NOT EXISTS profile_identity(id INTEGER PRIMARY KEY CHECK(id=1),profile_id TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS profile_revision(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL DEFAULT 1);
 INSERT OR IGNORE INTO profile_revision(id,version) VALUES(1,1);
 `,
].join("\n");
