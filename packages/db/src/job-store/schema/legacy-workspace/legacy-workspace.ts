import { randomUUID } from "node:crypto";
import { chmodSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createProfileWorkspace } from "../../profile-workspace/profile-workspace";
import type { JobStore } from "../../shared/store";
import { importApplications } from "./legacy-workspace-applications";
import { importJobSites, importJobs } from "./legacy-workspace-jobs";
import {
  copyProfileRows,
  importPerson,
  readDefaults,
} from "./legacy-workspace-profile";
import { importResumes } from "./legacy-workspace-resumes";
import {
  readLegacyWorkspace,
  type LegacyWorkspace,
} from "./legacy-workspace-source";

const SOURCE = "job-finder-workspace.sqlite";
/** Imports retained data, never old queues, browser pages or permission to send. */
export function importLegacyWorkspace(
  store: JobStore,
  file: string,
  openStore: (file: string) => JobStore,
  destination?: string,
): void {
  if (
    store
      .sql("SELECT 1 FROM legacy_workspace_imports WHERE source=?")
      .get(SOURCE) ||
    !existsSync(file)
  )
    return;
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    source.exec("BEGIN");
    // A consistent snapshot includes any committed WAL rows. Never run the
    // retired migrations or open the source writable.
    const legacy = readLegacyWorkspace(source);
    const fresh = openStore(":memory:");
    let defaults;
    try {
      defaults = readDefaults(fresh);
    } finally {
      fresh.close();
    }
    // Keep an immutable copy of the destination too, before changing its rows.
    if (destination) {
      const backup = `${destination}.pre-legacy-import-${randomUUID()}.sqlite`;
      store.db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
      if (process.platform !== "win32") chmodSync(backup, 0o600);
    }
    store.transaction(() => {
      // Another opener may have completed the import while we read the source.
      if (
        store
          .sql("SELECT 1 FROM legacy_workspace_imports WHERE source=?")
          .get(SOURCE)
      )
        return;
      const emptyProfile = importPerson(store, legacy, defaults);
      const siteIds = importJobSites(store, legacy);
      const ids = importJobs(store, legacy, siteIds);
      const requireJob = (oldId: string) => {
        const id = ids.get(oldId);
        if (id === undefined)
          throw new Error(
            "An older document or application has no saved job. Its data is unchanged.",
          );
        return id;
      };
      importResumes(store, legacy, requireJob);
      importApplications(store, legacy, requireJob);
      copyProfileRows(source, store);
      if (!importedAll(store, legacy, { requireJob, siteIds, emptyProfile }))
        throw new Error(
          "The imported workspace did not pass verification. Its data is unchanged.",
        );
      store
        .sql(
          "INSERT INTO legacy_workspace_imports(source,completed_at,counts_json) VALUES(?,?,?)",
        )
        .run(
          SOURCE,
          new Date().toISOString(),
          JSON.stringify({
            jobs: legacy.jobs.length,
            resumes: legacy.drafts.length,
            applications: legacy.applications.length,
            sources: siteIds.size,
            targets: legacy.goals?.targetRoles.length ?? 0,
          }),
        );
    });
  } catch {
    // Native file errors and JSON errors can contain private paths or values.
    throw new Error(
      "The older workspace could not be imported. Its data is unchanged.",
    );
  } finally {
    if (source.isTransaction) source.exec("ROLLBACK");
    source.close();
  }
}

/** Every row the older file held is in this store, and the file is sound. */
function importedAll(
  store: JobStore,
  { jobs, drafts, applications, profile }: LegacyWorkspace,
  imported: {
    requireJob: (oldId: string) => number;
    siteIds: ReadonlyMap<string, number>;
    emptyProfile: boolean;
  },
): boolean {
  const { requireJob, siteIds, emptyProfile } = imported;
  const mapped = Number(
    store.sql("SELECT count(*) AS n FROM legacy_workspace_jobs").get()!.n,
  );
  const present = (
    table: string,
    key: string,
    expected: readonly (number | string)[],
  ) =>
    Number(
      store
        .sql(
          `SELECT count(*) AS n FROM ${table} WHERE ${key} IN (SELECT value FROM json_each(?))`,
        )
        .get(JSON.stringify(expected))!.n,
    ) === new Set(expected).size;
  return !(
    mapped !== jobs.length ||
    !present(
      "resumes",
      "job_id",
      drafts.map((r) => requireJob(r.jobId)),
    ) ||
    !present(
      "applications",
      "job_id",
      applications.map((r) => requireJob(r.jobId)),
    ) ||
    !present("job_sites", "id", [...siteIds.values()]) ||
    (profile &&
      emptyProfile &&
      createProfileWorkspace(store).profile.read().fullName !==
        profile.fullName) ||
    store.db.prepare("PRAGMA foreign_key_check").all().length ||
    store.db.prepare("PRAGMA quick_check").get()!.quick_check !== "ok"
  );
}
