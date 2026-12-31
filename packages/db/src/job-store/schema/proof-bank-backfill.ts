import {
  resolveProofEntryProvenance,
  type CandidateExperience,
  type CandidateProject,
  type CandidateProofBankEntry,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

/**
 * Current backfill matcher version. Bump whenever certainty-only matching is
 * improved so existing databases that latched an older version automatically
 * re-run the idempotent backfill once on startup without overwriting saved
 * provenance or re-running on subsequent launches.
 */
export const PROOF_BANK_BACKFILL_VERSION = 2;

export const PROOF_BANK_BACKFILL_SCHEMA = `
CREATE TABLE IF NOT EXISTS profile_proof_bank_provenance_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  migrated INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0
);
`;

interface ProofBankProvenanceBackfillReport {
  scanned: number;
  backfilled: number;
  leftUnattributed: number;
  skippedAlreadyMigrated: boolean;
}

interface BackfillProofBankProvenanceOptions {
  /**
   * Skip scanning when `profile_proof_bank_provenance_meta` already records
   * `migrated = 1` at `version >= PROOF_BANK_BACKFILL_VERSION`.
   */
  skipIfMigrated?: boolean;
}

interface RawProofBankRow {
  id: unknown;
  title: unknown;
  claim: unknown;
  hero_metric: unknown;
  supporting_context: unknown;
}

interface RawExperienceRow {
  id: unknown;
  company_name: unknown;
  company_url: unknown;
  title: unknown;
  employment_type: unknown;
  location: unknown;
  start_date: unknown;
  end_date: unknown;
  is_current: unknown;
  is_draft: unknown;
  summary: unknown;
  people_management_scope: unknown;
  ownership_scope: unknown;
}

interface RawProjectRow {
  id: unknown;
  name: unknown;
  project_type: unknown;
  summary: unknown;
  role: unknown;
  outcome: unknown;
  project_url: unknown;
  repository_url: unknown;
  case_study_url: unknown;
}

interface RawProfileItemRow {
  scope: string;
  owner: string;
  field: string;
  value: string;
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function ensureProofBankBackfillMetaSchema(db: DatabaseSync): void {
  db.exec(PROOF_BANK_BACKFILL_SCHEMA);
  const columns = db
    .prepare(
      "SELECT name FROM pragma_table_info('profile_proof_bank_provenance_meta')",
    )
    .all() as { name: string }[];
  if (!columns.some((column) => column.name === "version")) {
    db.exec(
      "ALTER TABLE profile_proof_bank_provenance_meta ADD COLUMN version INTEGER NOT NULL DEFAULT 0",
    );
  }
}

export function markProofBankProvenanceBackfilled(db: DatabaseSync): void {
  ensureProofBankBackfillMetaSchema(db);
  db.prepare(
    `INSERT INTO profile_proof_bank_provenance_meta (id, migrated, version)
     VALUES (1, 1, ?)
     ON CONFLICT(id) DO UPDATE SET migrated = 1, version = excluded.version`,
  ).run(PROOF_BANK_BACKFILL_VERSION);
}

/** What the saved lists say: achievements per experience, projects per proof. */
function readProfileItems(db: DatabaseSync) {
  const itemRows = db
    .prepare(
      `SELECT scope, owner, field, value
         FROM profile_items
         WHERE (scope = 'experiences' AND field = 'achievements')
            OR (scope = 'proofBank' AND field = 'projectIds')
         ORDER BY position, id`,
    )
    .all() as unknown as RawProfileItemRow[];

  const achievementsByExperience = new Map<string, string[]>();
  const projectIdsByProof = new Map<string, string[]>();
  for (const item of itemRows) {
    if (item.scope === "experiences" && item.field === "achievements") {
      const list = achievementsByExperience.get(item.owner) ?? [];
      list.push(item.value);
      achievementsByExperience.set(item.owner, list);
    } else if (item.scope === "proofBank" && item.field === "projectIds") {
      const list = projectIdsByProof.get(item.owner) ?? [];
      list.push(item.value);
      projectIdsByProof.set(item.owner, list);
    }
  }
  return { achievementsByExperience, projectIdsByProof };
}

function readExperiences(
  db: DatabaseSync,
  achievementsByExperience: ReadonlyMap<string, string[]>,
): CandidateExperience[] {
  const rawExperiences = db
    .prepare(
      `SELECT id, company_name, company_url, title, employment_type, location,
                start_date, end_date, is_current, is_draft, summary,
                people_management_scope, ownership_scope
         FROM profile_experiences
         ORDER BY seq, id`,
    )
    .all() as unknown as RawExperienceRow[];

  const experiences: CandidateExperience[] = [];
  for (const row of rawExperiences) {
    if (typeof row.id !== "string" || !row.id.trim()) continue;
    experiences.push({
      id: row.id,
      companyName: asStringOrNull(row.company_name),
      companyUrl: asStringOrNull(row.company_url),
      title: asStringOrNull(row.title),
      employmentType: asStringOrNull(row.employment_type),
      location: asStringOrNull(row.location),
      workMode: [],
      startDate: asStringOrNull(row.start_date),
      endDate: asStringOrNull(row.end_date),
      isCurrent: Boolean(row.is_current),
      isDraft: Boolean(row.is_draft),
      summary: asStringOrNull(row.summary),
      achievements: achievementsByExperience.get(row.id) ?? [],
      skills: [],
      domainTags: [],
      peopleManagementScope: asStringOrNull(row.people_management_scope),
      ownershipScope: asStringOrNull(row.ownership_scope),
    });
  }
  return experiences;
}

function readProjects(db: DatabaseSync): CandidateProject[] {
  const rawProjects = db
    .prepare(
      `SELECT id, name, project_type, summary, role, outcome,
                project_url, repository_url, case_study_url
         FROM profile_projects
         ORDER BY seq, id`,
    )
    .all() as unknown as RawProjectRow[];

  const projects: CandidateProject[] = [];
  for (const row of rawProjects) {
    if (typeof row.id !== "string" || !row.id.trim()) continue;
    projects.push({
      id: row.id,
      name: typeof row.name === "string" ? row.name : "",
      projectType: asStringOrNull(row.project_type),
      summary: asStringOrNull(row.summary),
      role: asStringOrNull(row.role),
      skills: [],
      outcome: asStringOrNull(row.outcome),
      projectUrl: asStringOrNull(row.project_url),
      repositoryUrl: asStringOrNull(row.repository_url),
      caseStudyUrl: asStringOrNull(row.case_study_url),
    });
  }
  return projects;
}

/** The proof as the matcher reads it, or null when it can't be attributed. */
function unattributedProof(
  row: RawProofBankRow,
  projectIdsByProof: ReadonlyMap<string, string[]>,
): CandidateProofBankEntry | null {
  const id = typeof row.id === "string" ? row.id : "";
  const title = typeof row.title === "string" ? row.title : "";
  const claim = typeof row.claim === "string" ? row.claim : "";
  if (!id.trim() || !claim.trim()) {
    return null;
  }

  const projectIds = (projectIdsByProof.get(id) ?? [])
    .map((projectId) => projectId.trim())
    .filter(Boolean);
  if (projectIds.length > 0) {
    return null;
  }

  return {
    id,
    title,
    claim,
    heroMetric: asStringOrNull(row.hero_metric),
    supportingContext: asStringOrNull(row.supporting_context),
    experienceId: null,
    employerName: null,
    roleTitle: null,
    roleFamilies: [],
    projectIds: [],
    linkIds: [],
  };
}

/** Names the experience each proof surely came from; returns how many. */
function attributeProofs(
  db: DatabaseSync,
  rows: readonly RawProofBankRow[],
  projectIdsByProof: ReadonlyMap<string, string[]>,
  evidence: {
    experiences: CandidateExperience[];
    projects: CandidateProject[];
  },
): number {
  if (!evidence.experiences.some((experience) => !experience.isDraft)) return 0;
  const updateStmt = db.prepare(
    `UPDATE profile_proof_bank
         SET experience_id = ?, employer_name = ?, role_title = ?
         WHERE id = ?
           AND NULLIF(trim(coalesce(experience_id, '')), '') IS NULL
           AND NULLIF(trim(coalesce(employer_name, '')), '') IS NULL
           AND NULLIF(trim(coalesce(role_title, '')), '') IS NULL`,
  );

  let backfilled = 0;
  for (const row of rows) {
    const entry = unattributedProof(row, projectIdsByProof);
    if (!entry) continue;
    const provenance = resolveProofEntryProvenance(entry, evidence);

    if (
      provenance.attribution === "experience" &&
      provenance.experienceId &&
      provenance.employerName &&
      provenance.roleTitle
    ) {
      const result = updateStmt.run(
        provenance.experienceId,
        provenance.employerName,
        provenance.roleTitle,
        entry.id,
      );
      if (Number(result.changes) > 0) {
        backfilled += 1;
      }
    }
  }
  return backfilled;
}

/**
 * Idempotent, certainty-only backfill for legacy `profile_proof_bank` rows whose
 * `experience_id`, `employer_name`, and `role_title` columns are all `NULL`
 * (and which have no saved `projectIds`).
 *
 * Reuses `@nestor/contracts`'s strict `resolveProofEntryProvenance` matcher so
 * rows are backfilled ONLY when saved non-draft profile experience evidence
 * uniquely establishes the exact experience, employer, and role with zero
 * competing employer/project overlap or same-employer stint ambiguity.
 * Ambiguous, multi-role, project-linked, draft-only, or unmatched rows stay
 * honestly unattributed (`NULL`).
 */
export function backfillProofBankProvenance(
  db: DatabaseSync,
  options: BackfillProofBankProvenanceOptions = {},
): ProofBankProvenanceBackfillReport {
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) {
    db.exec("BEGIN IMMEDIATE");
  }
  try {
    ensureProofBankBackfillMetaSchema(db);
    if (options.skipIfMigrated) {
      const meta = db
        .prepare(
          "SELECT migrated, version FROM profile_proof_bank_provenance_meta WHERE id = 1",
        )
        .get() as { migrated: number; version: number } | undefined;
      if (meta?.migrated === 1 && meta.version >= PROOF_BANK_BACKFILL_VERSION) {
        if (ownTransaction) db.exec("COMMIT");
        return {
          scanned: 0,
          backfilled: 0,
          leftUnattributed: 0,
          skippedAlreadyMigrated: true,
        };
      }
    }

    const unattributedRows = db
      .prepare(
        `SELECT id, title, claim, hero_metric, supporting_context
         FROM profile_proof_bank
         WHERE NULLIF(trim(coalesce(experience_id, '')), '') IS NULL
           AND NULLIF(trim(coalesce(employer_name, '')), '') IS NULL
           AND NULLIF(trim(coalesce(role_title, '')), '') IS NULL
         ORDER BY seq, id`,
      )
      .all() as unknown as RawProofBankRow[];

    if (unattributedRows.length === 0) {
      markProofBankProvenanceBackfilled(db);
      if (ownTransaction) db.exec("COMMIT");
      return {
        scanned: 0,
        backfilled: 0,
        leftUnattributed: 0,
        skippedAlreadyMigrated: false,
      };
    }

    const { achievementsByExperience, projectIdsByProof } =
      readProfileItems(db);
    const evidence = {
      experiences: readExperiences(db, achievementsByExperience),
      projects: readProjects(db),
    };
    const backfilled = attributeProofs(
      db,
      unattributedRows,
      projectIdsByProof,
      evidence,
    );
    markProofBankProvenanceBackfilled(db);
    if (ownTransaction) db.exec("COMMIT");

    return {
      scanned: unattributedRows.length,
      backfilled,
      leftUnattributed: unattributedRows.length - backfilled,
      skippedAlreadyMigrated: false,
    };
  } catch (error) {
    if (ownTransaction && db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  }
}
