import {
  ResumeSourceDocumentSchema,
  type ResumeSourceDocument,
  type StoredProfile,
} from "@nestor/contracts";

import { profileDataDirectory } from "../documents/profile-folder";
import { rebaseProfileResumeSource } from "../documents/rebase-profile-rows";
import { rebaseProfileResumeSourcePath } from "../documents/rebase-resume-source";
import type { JobStore } from "../shared/store";
import { notifyProfile } from "./notices";
import { invalidateProfileResumes } from "./profile-effects";
import {
  createProfileItems,
  createScalarValues,
  flatten,
  inflate,
  scalarSchema,
  type Fields,
  type ScalarTable,
} from "./profile-values";

const sourceFields = [
  "sourceId",
  "fileName",
  "uploadedAt",
  "storagePath",
  "sha256",
  "textUpdatedAt",
  "extractionStatus",
  "lastAnalyzedAt",
  "analysisProviderKind",
  "analysisProviderLabel",
  "sourceIdentity.fullName",
  "sourceIdentity.email",
  "ownership.acknowledgedSourceFullName",
  "ownership.acknowledgedSourceEmail",
  "ownership.acknowledgedAt",
];
const RESUME_TABLE: ScalarTable = {
  name: "profile_resume_source",
  fields: sourceFields,
  booleans: [],
  numbers: [],
};
export const RESUME_SOURCE_SCHEMA = [
  scalarSchema(RESUME_TABLE),
  "CREATE TABLE IF NOT EXISTS profile_resume_text(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT);",
].join("\n");

/** The resume the person brought in: its file, its text and who owns it. */
export function createResumeSourceStore(
  store: JobStore,
  empty: StoredProfile["baseResume"],
) {
  const items = createProfileItems(store);
  const source = createScalarValues(
    store,
    RESUME_TABLE,
    flatten({ ...empty, sourceId: empty.id }, sourceFields),
  );
  const dataDir = profileDataDirectory(store);
  rebaseProfileResumeSource(store);
  const warnings = () => items.values("resume", "1", "analysisWarnings");
  const readBody = () =>
    (
      store.sql("SELECT body FROM profile_resume_text WHERE id=1").get() as
        | { body: string | null }
        | undefined
    )?.body ?? null;
  return {
    /** The list/edit surface never loads the full imported resume text or file path. */
    overview() {
      const data = source.read();
      return {
        hasResumeText: Boolean(
          (
            store
              .sql(
                "SELECT body IS NOT NULL AS present FROM profile_resume_text WHERE id=1",
              )
              .get() as { present: number } | undefined
          )?.present,
        ),
        hasSavedResumeFile: Boolean(data.storagePath && data.sha256),
        resumeIdentityOwnership: ownershipFrom(data),
        resume: {
          ...inflate(data),
          id: data.sourceId,
          analysisWarnings: warnings(),
        },
      };
    },
    ownership: () =>
      ownershipFrom(
        source.read(
          sourceFields.filter((field) => field.startsWith("ownership.")),
        ),
      ),
    read(): ResumeSourceDocument {
      const data = inflate(source.read());
      const identity = data.sourceIdentity as
        | { fullName: string | null; email: string | null }
        | undefined;
      if (!identity?.fullName && !identity?.email) delete data.sourceIdentity;
      if (typeof data.storagePath === "string" && data.storagePath) {
        data.storagePath = rebaseProfileResumeSourcePath(
          data.storagePath,
          dataDir,
          {
            sourceId: typeof data.sourceId === "string" ? data.sourceId : null,
            fileName: typeof data.fileName === "string" ? data.fileName : null,
            sha256: typeof data.sha256 === "string" ? data.sha256 : null,
          },
        );
      }
      return ResumeSourceDocumentSchema.parse({
        ...data,
        textContent: readBody(),
        id: data.sourceId,
        analysisWarnings: warnings(),
      });
    },
    /** Accepted import facts only; file ownership stays at the main-process import boundary. */
    save: (
      document: ResumeSourceDocument,
      ownership: StoredProfile["resumeIdentityOwnership"] = null,
    ): void => {
      const parsed = ResumeSourceDocumentSchema.parse(document);
      const resolvedStoragePath = parsed.storagePath
        ? rebaseProfileResumeSourcePath(parsed.storagePath, dataDir, {
            sourceId: parsed.id,
            fileName: parsed.fileName,
            sha256: parsed.sha256,
          })
        : parsed.storagePath;
      store.transaction(() => {
        const flat = flatten(
          {
            ...parsed,
            storagePath: resolvedStoragePath,
            sourceId: parsed.id,
            ownership: ownership ?? {
              acknowledgedSourceFullName: null,
              acknowledgedSourceEmail: null,
              acknowledgedAt: null,
            },
          },
          sourceFields,
        );
        const previous = source.read([
          "sourceId",
          "fileName",
          "storagePath",
          "textUpdatedAt",
        ]);
        let changed = source.patch(
          Object.fromEntries(
            Object.entries(flat).map(([key, value]) => [key, value ?? null]),
          ),
        );
        const previousBody = readBody();
        store
          .sql(
            "INSERT INTO profile_resume_text(id,body) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE body IS NOT excluded.body",
          )
          .run(parsed.textContent);
        const bodyChanged = previousBody !== (parsed.textContent ?? null);
        changed = bodyChanged || changed;
        if (
          bodyChanged ||
          Object.keys(previous).some(
            (key) => previous[key] !== (flat[key] ?? null),
          )
        )
          invalidateProfileResumes(store);
        changed =
          items.patch(
            { scope: "resume", owner: "1", field: "analysisWarnings" },
            parsed.analysisWarnings,
          ) || changed;
        if (changed) notifyProfile(store);
      });
    },
  };
}

function ownershipFrom(data: Fields) {
  return data["ownership.acknowledgedAt"]
    ? {
        acknowledgedAt: data["ownership.acknowledgedAt"],
        acknowledgedSourceFullName:
          data["ownership.acknowledgedSourceFullName"],
        acknowledgedSourceEmail: data["ownership.acknowledgedSourceEmail"],
      }
    : null;
}
