import {
  createFreshStartCandidateProfile,
  followPrimaryContact,
  PatchProfileInputSchema,
  ProfileFieldsSchema,
  ProfileListsSchema,
  ProfileOverviewSchema,
  ProfileRecordCollectionSchema,
  ProfileRecordSchema,
  ResumeRenderProfileSchema,
  StoredProfileSchema,
  type PatchProfileInput,
  type ProfileLists,
  type ProfileOverview,
  type ResumeRenderProfile,
  type StoredProfile,
} from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import { notifyProfile } from "./notices";
import { reconcilePreferredLinkIds } from "./preferred-links";
import {
  invalidateChangedProfileResumes,
  invalidateProfileResumes,
  invalidateUnapprovedProfileResumes,
  RESUME_WRITER_LIST_FIELDS,
  RESUME_WRITER_SCALAR_FIELDS,
  resumeRenderHeaderChanged,
} from "./profile-effects";

import { createProfileRecords } from "./profile-records";
import {
  createProfileItems,
  createScalarValues,
  flatten,
  flattenLists,
  inflate,
  PROFILE_ITEMS_SCHEMA,
  readLists,
  scalarSchema,
  type ScalarTable,
} from "./profile-values";
import { PROFILE_RECORDS_SCHEMA } from "./record-tables";
import {
  createResumeSourceStore,
  RESUME_SOURCE_SCHEMA,
} from "./resume-source-store";
import {
  readWorkPermissions,
  saveWorkPermissions,
  WORK_PERMISSIONS_SCHEMA,
} from "./work-permissions";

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

export const PROFILE_SCHEMA = [
  PROFILE_FIELDS_SCHEMA,
  RESUME_SOURCE_SCHEMA,
  PROFILE_ITEMS_SCHEMA,
  PROFILE_RECORDS_SCHEMA,
  WORK_PERMISSIONS_SCHEMA,
].join("\n");

const profileLists = Object.keys(ProfileListsSchema.shape);

export function createProfileStore(store: JobStore) {
  return store.transaction(() => {
    const empty = StoredProfileSchema.parse(createFreshStartCandidateProfile());
    const values = createScalarValues(
      store,
      PROFILE_TABLE,
      flatten(empty, profileFields),
    );
    const items = createProfileItems(store);
    const fields = () => ProfileFieldsSchema.parse(values.read());
    const lists = (): ProfileLists =>
      ProfileListsSchema.parse(readLists(items, "profile", profileLists));
    const renderProfile = (): ResumeRenderProfile =>
      ResumeRenderProfileSchema.parse({
        ...inflate({ ...fields(), ...lists() }),
        links: records
          .all("links")
          .flatMap((row) =>
            row.collection === "links" && !row.record.isDraft
              ? [row.record]
              : [],
          ),
      });
    const records = createProfileRecords(store, (write) => {
      const before = renderProfile();
      const result = write();
      const after = renderProfile();
      if (resumeRenderHeaderChanged(before, after))
        invalidateUnapprovedProfileResumes(store);
      invalidateChangedProfileResumes(store, before, after);
      return result;
    });
    const resumeSource = createResumeSourceStore(store, empty.baseResume);
    store
      .sql("INSERT OR IGNORE INTO profile_identity(id,profile_id) VALUES (1,?)")
      .run(empty.id);
    if (values.created) invalidateProfileResumes(store);
    const parts = {
      values,
      items,
      fields,
      lists,
      renderProfile,
      records,
      resumeSource,
    };
    const { overview, read } = createProfileReads(store, parts);
    const patch = createProfilePatch(store, parts, overview);
    return {
      created: values.created,
      overview,
      records,
      read,
      replace: createProfileReplace(store, parts, patch),
      patch,
      setResumeSource: resumeSource.save,
      setWorkPermissions: (input: Parameters<typeof saveWorkPermissions>[1]) =>
        saveWorkPermissions(store, input),
    };
  });
}
export type ProfileStore = ReturnType<typeof createProfileStore>;

interface ProfileParts {
  values: ReturnType<typeof createScalarValues>;
  items: ReturnType<typeof createProfileItems>;
  fields: () => ReturnType<typeof ProfileFieldsSchema.parse>;
  lists: () => ProfileLists;
  renderProfile: () => ResumeRenderProfile;
  records: ReturnType<typeof createProfileRecords>;
  resumeSource: ReturnType<typeof createResumeSourceStore>;
}

function createProfileReads(
  store: JobStore,
  { fields, lists, records, resumeSource }: ProfileParts,
) {
  const profileId = () =>
    (
      store
        .sql("SELECT profile_id AS id FROM profile_identity WHERE id=1")
        .get() as { id: string }
    ).id;
  return {
    overview: (): ProfileOverview =>
      ProfileOverviewSchema.parse({
        ...resumeSource.overview(),
        id: profileId(),
        fields: fields(),
        lists: lists(),
        counts: records.counts(),
        experienceRequired: records.experienceRequired(),
        limitedWorkPermissions: readWorkPermissions(store),
      }),
    read: (): StoredProfile => {
      const data = inflate({ ...fields(), ...lists() });
      for (const kind of ProfileRecordCollectionSchema.options)
        data[kind] = records.all(kind).map((row) => row.record);
      const limitedWorkPermissions = readWorkPermissions(store);
      return StoredProfileSchema.parse({
        ...data,
        id: profileId(),
        baseResume: resumeSource.read(),
        workEligibility: {
          ...(data.workEligibility as Record<string, unknown>),
          ...(limitedWorkPermissions.length ? { limitedWorkPermissions } : {}),
        },
        resumeIdentityOwnership: resumeSource.ownership(),
      });
    },
  };
}

/** Imports and AI edits reconcile their accepted facts; unchanged rows are untouched. */
function createProfileReplace(
  store: JobStore,
  { items, records, resumeSource }: ProfileParts,
  patch: (input: PatchProfileInput) => ProfileOverview,
) {
  return (input: StoredProfile): void => {
    const next = StoredProfileSchema.parse(input);
    store.transaction(() => {
      // A profile from before Application facts existed leaves them as saved.
      const listKeys = Object.keys(ProfileListsSchema.shape).filter(
        (key) =>
          next.applicationFacts !== undefined ||
          !key.startsWith("applicationFacts."),
      );
      patch({
        fields: flatten(next, profileFields),
        lists: flattenLists(next, listKeys),
      });
      for (const collection of ProfileRecordCollectionSchema.options) {
        const incoming = new Set(next[collection].map((row) => row.id));
        for (const row of records.all(collection))
          if (!incoming.has(row.record.id))
            records.remove(collection, row.record.id);
        for (const record of next[collection])
          records.upsert(ProfileRecordSchema.parse({ collection, record }));
        records.reorder(
          collection,
          next[collection].map((row) => row.id),
        );
      }
      reconcilePreferredLinkIds(store, items, { pruneWhenEmpty: true });
      resumeSource.save(next.baseResume, next.resumeIdentityOwnership);
      saveWorkPermissions(
        store,
        next.workEligibility.limitedWorkPermissions ?? [],
      );
      const changed = store
        .sql(
          "UPDATE profile_identity SET profile_id=? WHERE id=1 AND profile_id<>?",
        )
        .run(next.id, next.id).changes;
      if (changed) notifyProfile(store);
    });
  };
}

function createProfilePatch(
  store: JobStore,
  { values, items, renderProfile }: ProfileParts,
  overview: () => ProfileOverview,
) {
  /** An email or phone for applications that only repeats the main one follows it. */
  const withInheritedContact = (fields: PatchProfileInput["fields"]) => {
    const before = values.read([
      "email",
      "phone",
      "applicationIdentity.preferredEmail",
      "applicationIdentity.preferredPhone",
    ]);
    const nextFields = { ...fields };
    for (const [primary, preferred] of [
      ["email", "applicationIdentity.preferredEmail"],
      ["phone", "applicationIdentity.preferredPhone"],
    ] as const) {
      // A full replacement (including an older workspace) supplies the
      // person's actual overrides. Null explicitly means inherit.
      if (
        nextFields[primary] !== undefined &&
        nextFields[preferred] === undefined
      )
        nextFields[preferred] = followPrimaryContact({
          before: before[primary] as string | null,
          after: nextFields[primary],
          preferred: before[preferred] as string | null,
          nextPreferred: before[preferred] as string | null,
          phone: primary === "phone",
        });
    }
    return nextFields;
  };
  return (input: PatchProfileInput): ProfileOverview => {
    const patch = PatchProfileInputSchema.parse(input);
    return store.transaction(() => {
      const beforeRender = renderProfile();
      const nextFields = withInheritedContact(patch.fields);
      const previousFields = values.read(Object.keys(nextFields));
      let resumeWriterInputChanged = Object.entries(nextFields).some(
        ([key, value]) =>
          value !== undefined &&
          (value ?? null) !== (previousFields[key] ?? null) &&
          RESUME_WRITER_SCALAR_FIELDS.has(key),
      );
      let changed = values.patch(nextFields, patch.expected);
      for (const [field, value] of Object.entries(patch.lists)) {
        if (value === undefined) continue;
        const touched = items.patch(
          { scope: "profile", owner: "1", field },
          value,
          patch.expectedLists?.[field as keyof typeof patch.expectedLists],
        );
        changed = touched || changed;
        resumeWriterInputChanged ||=
          touched && RESUME_WRITER_LIST_FIELDS.has(field);
      }
      if (patch.lists["applicationIdentity.preferredLinkIds"] !== undefined) {
        changed = reconcilePreferredLinkIds(store, items) || changed;
      }
      const afterRender = renderProfile();
      if (
        resumeWriterInputChanged ||
        resumeRenderHeaderChanged(beforeRender, afterRender)
      )
        invalidateUnapprovedProfileResumes(store);
      if (changed) notifyProfile(store);
      invalidateChangedProfileResumes(store, beforeRender, afterRender);
      return overview();
    });
  };
}
