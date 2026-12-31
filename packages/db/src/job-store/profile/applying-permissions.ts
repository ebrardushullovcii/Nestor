import {
  ApplicationAttestationKindSchema,
  convertsSalaryCurrency,
  defaultPreApprovedDeclarations,
  type ApplicationAttestationKind,
  type ApplicationSalaryDisclosureRule,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";

export type ApplyingPermissionsFact = {
  representMe: boolean;
  /** Present only when on, so earlier snapshots compare unchanged. */
  workHistoryComplete?: true;
  preApprovedDeclarations: ApplicationAttestationKind[];
  salaryDisclosure: ApplicationSalaryDisclosureRule;
  /**
   * Convert saved pay into the currency a form asks for. Always read;
   * absent only in records of facts saved before it was, which read as on
   * (its default) through `withApplyingPermissionDefaults`.
   */
  convertSalaryCurrency?: boolean;
};

/**
 * A permissions record with the defaults of permissions it predates, so a
 * record saved before `convertSalaryCurrency` existed compares unchanged
 * with today's facts unless the person actually turned it off.
 */
export function withApplyingPermissionDefaults(permissions: unknown): unknown {
  if (
    !permissions ||
    typeof permissions !== "object" ||
    Array.isArray(permissions) ||
    "convertSalaryCurrency" in permissions
  )
    return permissions;
  return { ...permissions, convertSalaryCurrency: true };
}

/** What a permissions record allows, one name per grant. */
function permissionGrants(
  permissions: Partial<ApplyingPermissionsFact> | null,
): Set<string> | null {
  if (!permissions || typeof permissions !== "object") return null;
  return new Set([
    ...(permissions.representMe === true ? ["representMe"] : []),
    ...(permissions.workHistoryComplete === true
      ? ["workHistoryComplete"]
      : []),
    ...(permissions.salaryDisclosure === "answer_from_profile"
      ? ["salaryDisclosure:answer_from_profile"]
      : []),
    // Absent in records that predate it: on, its default.
    ...(permissions.convertSalaryCurrency !== false
      ? ["convertSalaryCurrency"]
      : []),
    ...(Array.isArray(permissions.preApprovedDeclarations)
      ? permissions.preApprovedDeclarations.map(
          (kind) => `declaration:${String(kind)}`,
        )
      : []),
  ]);
}

function storedGrants(json: string | null): Set<string> | null {
  if (json === null) return null;
  try {
    return permissionGrants(
      JSON.parse(json) as Partial<ApplyingPermissionsFact> | null,
    );
  } catch {
    return null;
  }
}

/**
 * Turning a permission off withdraws only the unstarted reopenings a review
 * made while that permission was newly on for the form: on in the facts the
 * review saw (`answer_recheck_revision`), off in the facts the form last
 * read (`facts_revision`). A reopening for any other change (a saved answer,
 * a Profile edit, another permission) keeps its place, and an answer the
 * person linked directly (`answer_recheck_revision IS NULL`) is never
 * touched. When either record is missing, the review cannot show it did not
 * rely on the permission, so the form goes back to the model. A withdrawn
 * form is reviewed again against every change it has not read yet.
 */
export function withdrawRechecksRelyingOn(
  store: JobStore,
  revoked: ReadonlySet<string>,
): void {
  if (!revoked.size) return;
  const rows = store
    .sql(
      `SELECT a.id, r.permissions_json AS read_permissions,
              v.permissions_json AS reviewed_permissions
       FROM applications a
       LEFT JOIN application_facts_snapshot r ON r.revision = a.facts_revision
       LEFT JOIN application_facts_snapshot v ON v.revision = a.answer_recheck_revision
       WHERE a.answer_recheck_revision IS NOT NULL AND a.state = 'needs_you'`,
    )
    .all() as {
    id: number;
    read_permissions: string | null;
    reviewed_permissions: string | null;
  }[];
  const withdrawn = rows
    .filter((row) => {
      const read = storedGrants(row.read_permissions);
      const reviewed = storedGrants(row.reviewed_permissions);
      if (!read || !reviewed) return true;
      return [...revoked].some(
        (grant) => reviewed.has(grant) && !read.has(grant),
      );
    })
    .map((row) => row.id);
  if (!withdrawn.length) return;
  store
    .sql(
      `UPDATE applications
       SET answer_recheck_at = NULL,
           answer_recheck_revision = NULL,
           facts_triaged = CASE
             WHEN facts_triaged > facts_revision THEN facts_revision
             ELSE facts_triaged
           END
       WHERE id IN (SELECT value FROM json_each(?))
         AND answer_recheck_revision IS NOT NULL AND state = 'needs_you'`,
    )
    .run(JSON.stringify(withdrawn));
}

/** The grants `before` had that `after` no longer has. */
export function revokedGrants(
  before: ApplyingPermissionsFact,
  after: ApplyingPermissionsFact,
): Set<string> {
  const kept = permissionGrants(after)!;
  return new Set(
    [...permissionGrants(before)!].filter((grant) => !kept.has(grant)),
  );
}

/**
 * Pure read of applying permissions that affect which open form questions
 * Apply can answer on its own, without mutating `profile_settings`.
 */
export function readApplyingPermissions(
  store: JobStore,
): ApplyingPermissionsFact {
  const row = store
    .sql(
      `SELECT ai_behavior_applying_represent_me AS representMe,
              ai_behavior_applying_work_history_complete AS workHistoryComplete,
              salary_disclosure AS salaryDisclosure,
              convert_salary_currency AS convertSalaryCurrency
       FROM profile_settings WHERE id=1`,
    )
    .get() as
    | {
        representMe: number | null;
        workHistoryComplete: number | null;
        salaryDisclosure: string | null;
        convertSalaryCurrency: number | null;
      }
    | undefined;
  if (!row) {
    return {
      representMe: false,
      preApprovedDeclarations: [...defaultPreApprovedDeclarations].sort(),
      salaryDisclosure: "answer_from_profile",
      convertSalaryCurrency: true,
    };
  }
  const items = (
    store
      .sql(
        `SELECT value FROM profile_items
         WHERE scope='settings' AND owner='1'
           AND field='aiBehavior.applying.preApprovedDeclarations'
         ORDER BY position, id`,
      )
      .all() as { value: string }[]
  )
    .map((entry) => ApplicationAttestationKindSchema.safeParse(entry.value))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data);
  return {
    representMe: Boolean(row.representMe),
    ...(row.workHistoryComplete ? { workHistoryComplete: true as const } : {}),
    preApprovedDeclarations: [...new Set(items)].sort(),
    salaryDisclosure:
      row.salaryDisclosure === "answer_from_profile"
        ? "answer_from_profile"
        : "pause_for_user",
    // NULL (unset, older files) is on, as `convertsSalaryCurrency` reads it.
    convertSalaryCurrency: convertsSalaryCurrency(
      row.convertSalaryCurrency === null
        ? null
        : { convertSalaryCurrency: Boolean(row.convertSalaryCurrency) },
    ),
  };
}
