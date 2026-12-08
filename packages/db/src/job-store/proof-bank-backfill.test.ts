import {
  CandidateExperienceSchema,
  CandidateProjectSchema,
  CandidateProofBankEntrySchema,
  formatProofBankForModel,
} from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createProfileStore, openJobStore } from "./job-store";
import { backfillProofBankProvenance } from "./proof-bank-backfill";

function withTempDb(run: (file: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-proof-backfill-"));
  const file = path.join(dir, "jobs.sqlite");
  try {
    run(file);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore transient Windows file-handle teardown races.
    }
  }
}

function seedSyntheticProfile(file: string): void {
  const store = openJobStore(file);
  const profile = createProfileStore(store);

  const experiences = [
    {
      id: "exp_northwind_senior",
      companyName: "Northwind Commerce",
      title: "Senior Full-Stack Engineer",
      startDate: "2024-01",
      isCurrent: true,
      summary:
        "Leads storefront checkout services and real-time order screens.",
      achievements: [
        "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
        "Shared platform uptime improvement across regional clusters.",
      ],
    },
    {
      id: "exp_harbor_consultant",
      companyName: "Harbor Data L.L.C",
      title: "Database Consultant",
      startDate: "2022-01",
      isCurrent: true,
      summary:
        "Modernized relational reporting pipelines for enterprise clients.",
      achievements: [
        "Optimized SQL Server stored procedures and composite indexes, cutting billing query times by up to 55%.",
        "Shared platform uptime improvement across regional clusters.",
      ],
    },
    {
      id: "exp_twin_role_a",
      companyName: "Twin Stints Corp",
      title: "Backend Engineer",
      startDate: "2020-01",
      endDate: "2021-06",
      achievements: [
        "Automated nightly schema validation for enterprise reporting warehouses.",
      ],
    },
    {
      id: "exp_twin_role_b",
      companyName: "Twin Stints Corp",
      title: "Senior Backend Engineer",
      startDate: "2021-07",
      endDate: "2022-12",
      achievements: [
        "Automated nightly schema validation for enterprise reporting warehouses.",
        "Cut billing pipeline processing time by 48% across settlement jobs and nightly exports.",
      ],
    },
    {
      id: "exp_twin_role_c",
      companyName: "Twin Stints Corp",
      title: "Staff Backend Engineer",
      startDate: "2023-01",
      endDate: "2023-12",
      achievements: [
        "Cut billing pipeline processing time by 48% across settlement jobs.",
      ],
    },
    {
      id: "exp_draft_only",
      companyName: "Draft Labs",
      title: "Principal Engineer",
      isDraft: true,
      achievements: ["Reduced synthetic benchmark cold starts by 70%."],
    },
    {
      id: "exp_missing_title",
      companyName: "Untitled Co",
      title: null,
      achievements: ["Cut warehouse batch import errors by 42%."],
    },
    {
      id: "exp_project_overlap",
      companyName: "Overlap Tech",
      title: "Systems Engineer",
      achievements: [
        "Published WAL throughput harness adopted by 1,200 users.",
      ],
    },
  ];

  for (const exp of experiences) {
    profile.records.upsert({
      collection: "experiences",
      record: CandidateExperienceSchema.parse(exp),
    });
  }

  profile.records.upsert({
    collection: "projects",
    record: CandidateProjectSchema.parse({
      id: "proj_ledger",
      name: "LedgerBench",
      role: "Creator",
      summary: "Open-source SQLite WAL benchmark runner.",
      outcome: "Published WAL throughput harness adopted by 1,200 users.",
    }),
  });

  const proofs = [
    // 1. Certain match: verbatim claim, pure metric, grounded title & supportingContext.
    {
      id: "proof_certain_harbor",
      title: "Database Consultant",
      claim:
        "Optimized SQL Server stored procedures and composite indexes, cutting billing query times by up to 55%.",
      heroMetric: "55%",
      supportingContext:
        "Modernized relational reporting pipelines for enterprise clients.",
    },
    // 2. Certain match without supportingContext.
    {
      id: "proof_certain_northwind",
      title: "Senior Full-Stack Engineer",
      claim:
        "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
      heroMetric: "35%",
    },
    // 3. Ambiguous across two distinct employers -> MUST stay NULL.
    {
      id: "proof_competing_employers",
      title: "Shared platform uptime improvement across regional clusters.",
      claim: "Shared platform uptime improvement across regional clusters.",
    },
    // 4. Same-employer multi-role tie -> MUST stay NULL (role uncertain).
    {
      id: "proof_multi_role_same_employer",
      title: "Twin Stints Corp",
      claim:
        "Automated nightly schema validation for enterprise reporting warehouses.",
    },
    // 4b. Same-employer overlapping sibling stint (exact match on one stint, overlapping claim on another) -> MUST stay NULL.
    {
      id: "proof_same_employer_overlapping_stint",
      title: "Staff Backend Engineer",
      claim:
        "Cut billing pipeline processing time by 48% across settlement jobs.",
      heroMetric: "48%",
    },
    // 5. Unmatched standalone proof -> MUST stay NULL.
    {
      id: "proof_unmatched",
      title: "Workshop instructor",
      claim: "Taught distributed tracing to 80 engineers.",
      heroMetric: "80",
    },
    // 6. Ungrounded supportingContext prose -> MUST stay NULL.
    {
      id: "proof_ungrounded_context",
      title: "Database Consultant",
      claim:
        "Optimized SQL Server stored procedures and composite indexes, cutting billing query times by up to 55%.",
      heroMetric: "55%",
      supportingContext: "Also cut cloud spend by $2M annually.",
    },
    // 7. Metric disagreement -> MUST stay NULL.
    {
      id: "proof_metric_mismatch",
      title: "Database Consultant",
      claim:
        "Optimized SQL Server stored procedures and composite indexes, cutting billing query times by up to 55%.",
      heroMetric: "75%",
    },
    // 8. Competing project overlaps an experience claim -> MUST stay NULL.
    {
      id: "proof_project_overlap",
      title: "Systems Engineer",
      claim: "Published WAL throughput harness adopted by 1,200 users.",
      heroMetric: "1,200",
    },
    // 9. Draft-only matching experience -> MUST stay NULL.
    {
      id: "proof_draft_only",
      title: "Principal Engineer",
      claim: "Reduced synthetic benchmark cold starts by 70%.",
      heroMetric: "70%",
    },
    // 10. Incomplete experience missing role title -> MUST stay NULL.
    {
      id: "proof_incomplete_experience",
      title: "Untitled Co",
      claim: "Cut warehouse batch import errors by 42%.",
      heroMetric: "42%",
    },
    // 11. Project-linked proof (valid projectId) -> MUST stay NULL.
    {
      id: "proof_linked_project",
      title: "Senior Full-Stack Engineer",
      claim:
        "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
      heroMetric: "35%",
      projectIds: ["proj_ledger"],
    },
    // 12. Dangling projectId -> MUST stay NULL.
    {
      id: "proof_dangling_project",
      title: "Senior Full-Stack Engineer",
      claim:
        "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
      heroMetric: "35%",
      projectIds: ["proj_deleted_404"],
    },
  ];

  for (const proof of proofs) {
    profile.records.upsert({
      collection: "proofBank",
      record: CandidateProofBankEntrySchema.parse(proof),
    });
  }

  store.close();
}

describe("profile_proof_bank certainty-only backfill migration", () => {
  it("backfills pre-PR-#673 rows only for certain matches, stays idempotent, and preserves later user clears", () => {
    withTempDb((file) => {
      seedSyntheticProfile(file);

      // Simulate a pre-PR-#673 file missing the three provenance columns and meta table.
      const legacy = new DatabaseSync(file);
      legacy.exec("ALTER TABLE profile_proof_bank DROP COLUMN experience_id");
      legacy.exec("ALTER TABLE profile_proof_bank DROP COLUMN employer_name");
      legacy.exec("ALTER TABLE profile_proof_bank DROP COLUMN role_title");
      legacy.exec("DROP TABLE IF EXISTS profile_proof_bank_provenance_meta");
      legacy.close();

      const upgraded = openJobStore(file);
      const profile = createProfileStore(upgraded).read();
      const byId = new Map(profile.proofBank.map((entry) => [entry.id, entry]));

      // Certain matches are populated with exact experienceId, employerName, and roleTitle.
      expect(byId.get("proof_certain_harbor")).toMatchObject({
        experienceId: "exp_harbor_consultant",
        employerName: "Harbor Data L.L.C",
        roleTitle: "Database Consultant",
      });
      expect(byId.get("proof_certain_northwind")).toMatchObject({
        experienceId: "exp_northwind_senior",
        employerName: "Northwind Commerce",
        roleTitle: "Senior Full-Stack Engineer",
      });

      // Model-facing provenance marks backfilled entries as saved (no inferred warning).
      const modelProofs = new Map(
        formatProofBankForModel(profile).map((entry) => [entry.id, entry]),
      );
      expect(modelProofs.get("proof_certain_harbor")?.provenance).toEqual({
        attribution: "experience",
        source: "saved",
        label: "Harbor Data L.L.C — Database Consultant",
        experienceId: "exp_harbor_consultant",
        employerName: "Harbor Data L.L.C",
        roleTitle: "Database Consultant",
      });

      // Every ambiguous, multi-role, draft-only, ungrounded, mismatched, incomplete,
      // or project-linked row remains honestly unattributed (NULL columns).
      for (const id of [
        "proof_competing_employers",
        "proof_multi_role_same_employer",
        "proof_same_employer_overlapping_stint",
        "proof_unmatched",
        "proof_ungrounded_context",
        "proof_metric_mismatch",
        "proof_project_overlap",
        "proof_draft_only",
        "proof_incomplete_experience",
        "proof_linked_project",
        "proof_dangling_project",
      ]) {
        expect(byId.get(id), `${id} should stay NULL`).toMatchObject({
          experienceId: null,
          employerName: null,
          roleTitle: null,
        });
      }

      const snapshotAfterUpgrade = JSON.stringify(profile.proofBank);
      upgraded.close();

      // Reopening is idempotent.
      const reopened = openJobStore(file);
      const reopenedProfileStore = createProfileStore(reopened);
      expect(JSON.stringify(reopenedProfileStore.read().proofBank)).toBe(
        snapshotAfterUpgrade,
      );

      // If the user explicitly clears provenance afterwards, restarting preserves NULL.
      const harborProof = reopenedProfileStore.records.get(
        "proofBank",
        "proof_certain_harbor",
      );
      if (!harborProof || harborProof.collection !== "proofBank") {
        throw new Error("Expected proof_certain_harbor record");
      }
      reopenedProfileStore.records.upsert({
        collection: "proofBank",
        record: {
          ...harborProof.record,
          experienceId: null,
          employerName: null,
          roleTitle: null,
        },
      });
      reopened.close();

      const afterClear = openJobStore(file);
      const clearedRow = createProfileStore(afterClear)
        .read()
        .proofBank.find((entry) => entry.id === "proof_certain_harbor");
      expect(clearedRow).toMatchObject({
        experienceId: null,
        employerName: null,
        roleTitle: null,
      });
      afterClear.close();
    });
  });

  it("backfills post-PR-#673 NULL rows when columns already exist without overwriting explicit provenance", () => {
    withTempDb((file) => {
      seedSyntheticProfile(file);

      // Add explicit provenance rows that must never be overwritten, then drop the
      // backfill meta table to simulate a DB already migrated by PR #673.
      const seeded = openJobStore(file);
      const seededProfile = createProfileStore(seeded);
      seededProfile.records.upsert({
        collection: "proofBank",
        record: CandidateProofBankEntrySchema.parse({
          id: "proof_explicit_employer_only",
          title: "Database Consultant",
          claim:
            "Optimized SQL Server stored procedures and composite indexes, cutting billing query times by up to 55%.",
          heroMetric: "55%",
          employerName: "Cedar Advisory",
        }),
      });
      seededProfile.records.upsert({
        collection: "proofBank",
        record: CandidateProofBankEntrySchema.parse({
          id: "proof_explicit_dangling_exp",
          title: "Senior Full-Stack Engineer",
          claim:
            "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
          heroMetric: "35%",
          experienceId: "exp_deleted_legacy",
        }),
      });
      seededProfile.records.upsert({
        collection: "proofBank",
        record: CandidateProofBankEntrySchema.parse({
          id: "proof_explicit_role_only",
          title: "Senior Full-Stack Engineer",
          claim:
            "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
          heroMetric: "35%",
          roleTitle: "Independent Architect",
        }),
      });
      seeded.close();

      const postPr673 = new DatabaseSync(file);
      postPr673.exec("DROP TABLE profile_proof_bank_provenance_meta");
      postPr673.close();

      const upgraded = openJobStore(file);
      const byId = new Map(
        createProfileStore(upgraded)
          .read()
          .proofBank.map((entry) => [entry.id, entry]),
      );

      // Existing NULL certain matches are backfilled.
      expect(byId.get("proof_certain_harbor")).toMatchObject({
        experienceId: "exp_harbor_consultant",
        employerName: "Harbor Data L.L.C",
        roleTitle: "Database Consultant",
      });
      expect(byId.get("proof_certain_northwind")).toMatchObject({
        experienceId: "exp_northwind_senior",
        employerName: "Northwind Commerce",
        roleTitle: "Senior Full-Stack Engineer",
      });

      // Explicit rows are untouched.
      expect(byId.get("proof_explicit_employer_only")).toMatchObject({
        experienceId: null,
        employerName: "Cedar Advisory",
        roleTitle: null,
      });
      expect(byId.get("proof_explicit_dangling_exp")).toMatchObject({
        experienceId: "exp_deleted_legacy",
        employerName: null,
        roleTitle: null,
      });
      expect(byId.get("proof_explicit_role_only")).toMatchObject({
        experienceId: null,
        employerName: null,
        roleTitle: "Independent Architect",
      });

      // Ambiguous rows stay NULL.
      expect(byId.get("proof_competing_employers")).toMatchObject({
        experienceId: null,
        employerName: null,
        roleTitle: null,
      });
      expect(byId.get("proof_multi_role_same_employer")).toMatchObject({
        experienceId: null,
        employerName: null,
        roleTitle: null,
      });
      upgraded.close();
    });
  });

  it("is directly idempotent when run repeatedly and skips malformed seed rows safely", () => {
    withTempDb((file) => {
      seedSyntheticProfile(file);
      const store = openJobStore(file);

      // Insert a synthetic malformed/seed row with NULL claim/title (as in schema tests).
      store.db
        .prepare(
          "INSERT INTO profile_proof_bank (id, title, claim) VALUES (?, NULL, NULL)",
        )
        .run("seed_null_row");

      const first = backfillProofBankProvenance(store.db);
      expect(first).toEqual({
        scanned: 14,
        backfilled: 2,
        leftUnattributed: 12,
        skippedAlreadyMigrated: false,
      });

      const second = backfillProofBankProvenance(store.db);
      expect(second).toEqual({
        scanned: 12,
        backfilled: 0,
        leftUnattributed: 12,
        skippedAlreadyMigrated: false,
      });

      const skipped = backfillProofBankProvenance(store.db, {
        skipIfMigrated: true,
      });
      expect(skipped).toEqual({
        scanned: 0,
        backfilled: 0,
        leftUnattributed: 0,
        skippedAlreadyMigrated: true,
      });

      store.close();
    });
  });

  it("marks brand-new databases migrated so manually unattributed proofs stay untouched across restarts", () => {
    withTempDb((file) => {
      seedSyntheticProfile(file);

      // Reopening a brand-new DB without simulating a pre-backfill upgrade must not
      // auto-link manually unattributed entries.
      const reopened = openJobStore(file);
      const harbor = createProfileStore(reopened)
        .read()
        .proofBank.find((entry) => entry.id === "proof_certain_harbor");
      expect(harbor).toMatchObject({
        experienceId: null,
        employerName: null,
        roleTitle: null,
      });
      reopened.close();
    });
  });
});
