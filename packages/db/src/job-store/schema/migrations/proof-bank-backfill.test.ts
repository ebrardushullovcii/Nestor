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
import { createProfileStore } from "../../job-store";
import {
  backfillProofBankProvenance,
  PROOF_BANK_BACKFILL_VERSION,
} from "./proof-bank-backfill";
import { openJobStore } from "../../open-job-store";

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
      const meta = reopened.db
        .prepare(
          "SELECT migrated, version FROM profile_proof_bank_provenance_meta WHERE id = 1",
        )
        .get() as { migrated: number; version: number } | undefined;
      expect(meta).toEqual({
        migrated: 1,
        version: PROOF_BANK_BACKFILL_VERSION,
      });
      reopened.close();
    });
  });

  it("re-runs v2 backfill on databases where v1 latched migrated=1, backfilling paraphrased/reordered/split claims while keeping ambiguous rows NULL", () => {
    withTempDb((file) => {
      const store = openJobStore(file);
      const profileStore = createProfileStore(store);

      const experiences = [
        {
          id: "exp_linden_lead",
          companyName: "Linden Freight",
          title: "Principal Platform Engineer",
          startDate: "2023-06",
          isCurrent: true,
          summary: "Owns warehouse dispatch screens and carrier integrations.",
          achievements: [
            "Warehouse scanner screen from 18 seconds to 3 seconds (83%).",
            "It previously fetched the entire inventory ledger and filtered in the browser.",
            "Rewrote it to query indexed SKU partitions, paginate rows, and cache lookup tables.",
            "About 35% less effort per carrier webhook integration, with four freight carriers onboarded.",
            "Carriers used to hook straight into core dispatch handlers.",
            "Rebuilt this as one internal shipment contract with a thin adapter per carrier.",
          ],
        },
        {
          id: "exp_linden_qa",
          companyName: "Linden Freight",
          title: "Quality Operations Lead",
          startDate: "2021-04",
          endDate: "2023-05",
          summary: "Led release QA operations and customer escalations.",
          achievements: [
            "Escaped billing defects down around 35%. Added a release-readiness checklist and mandatory regression sign-off for high-volume routes.",
            "Grew the release QA group from three to seven and selected its automation framework and triage workflow.",
          ],
        },
        {
          id: "exp_kestrel_ops",
          companyName: "Kestrel Health",
          title: "Reliability Consultant",
          startDate: "2022-01",
          isCurrent: true,
          summary: "Clinical triage reliability and onboarding mentorship.",
          achievements: [
            "Critical triage services restored within three hours of an outage, 99.8% uptime. Authored failure runbooks and automated rollbacks for every release.",
            "Shared deployment pipeline runtime cut by 40% across backend services.",
          ],
        },
        {
          id: "exp_competing_ops",
          companyName: "Cobalt Systems",
          title: "Build Engineer",
          startDate: "2020-01",
          endDate: "2021-12",
          achievements: [
            "Shared deployment pipeline runtime cut by 40% across regional services.",
          ],
        },
      ];

      for (const exp of experiences) {
        profileStore.records.upsert({
          collection: "experiences",
          record: CandidateExperienceSchema.parse(exp),
        });
      }

      const proofs = [
        // Paraphrased split-story claim (multi-sentence achievement window + abbreviated heroMetric)
        {
          id: "proof_split_scanner",
          title:
            "Cut warehouse scanner screen load from 18 seconds to 3 seconds",
          claim:
            "Rewrote the warehouse scanner screen to query indexed SKU partitions, paginate rows, and cache lookup tables, reducing load from 18 seconds to 3 seconds (83%).",
          heroMetric: "18s → 3s (83%)",
          supportingContext:
            "Previously fetched the full inventory ledger and filtered in the browser.",
        },
        // Multi-stint disambiguation at Linden Freight (same ~35% figure, carrier integrations)
        {
          id: "proof_linden_carriers",
          title: "Cut carrier webhook integration effort by about 35%",
          claim:
            "Rebuilt carrier integrations as one internal shipment contract with a thin adapter per carrier, reducing effort by about 35% while onboarding four freight carriers.",
          heroMetric: "~35% less effort; 4 carriers",
          supportingContext:
            "Carriers previously hooked straight into core dispatch handlers.",
        },
        // Multi-stint disambiguation at Linden Freight (same ~35% figure, escaped billing defects)
        {
          id: "proof_linden_defects",
          title: "Reduced escaped billing defects by ~35%",
          claim:
            "Added a release-readiness checklist and mandatory regression sign-off for high-volume routes, reducing escaped billing defects by around 35%.",
          heroMetric: "~35% fewer billing defects",
          supportingContext: "Release QA leadership at Linden Freight.",
        },
        // Reordered single achievement with hyphenated-vs-spelled duration unit
        {
          id: "proof_kestrel_uptime",
          title:
            "Restored critical triage services within three hours at 99.8% uptime",
          claim:
            "Authored failure runbooks and automated rollbacks for every release, enabling critical triage services to be restored within three hours of an outage at 99.8% uptime.",
          heroMetric: "3-hour restoration; 99.8% uptime",
        },
        // Genuinely ambiguous paraphrased claim across two employers -> MUST stay NULL
        {
          id: "proof_ambiguous_pipeline",
          title: "Cut deployment pipeline runtime by 40%",
          claim:
            "Reduced shared deployment pipeline runtime by 40% across services.",
          heroMetric: "40% faster pipelines",
        },
        // Explicit user attribution must never be overwritten
        {
          id: "proof_explicit_preserved",
          title: "Custom advisory attribution",
          claim:
            "Grew the release QA group from three to seven and selected its automation framework and triage workflow.",
          employerName: "External Advisory",
        },
      ];

      for (const proof of proofs) {
        profileStore.records.upsert({
          collection: "proofBank",
          record: CandidateProofBankEntrySchema.parse(proof),
        });
      }
      store.close();

      // Simulate a PR #676 (v1) database where profile_proof_bank_provenance_meta
      // only has (id, migrated) and already latched migrated = 1 with 0 rows backfilled.
      const v1Db = new DatabaseSync(file);
      v1Db.exec("DROP TABLE profile_proof_bank_provenance_meta");
      v1Db.exec(`
        CREATE TABLE profile_proof_bank_provenance_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          migrated INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO profile_proof_bank_provenance_meta (id, migrated) VALUES (1, 1);
      `);
      v1Db.close();

      // Opening the store must upgrade the meta schema, re-run v2 backfill once,
      // and latch version = PROOF_BANK_BACKFILL_VERSION.
      const upgraded = openJobStore(file);
      const upgradedProfile = createProfileStore(upgraded).read();
      const byId = new Map(
        upgradedProfile.proofBank.map((entry) => [entry.id, entry]),
      );

      expect(byId.get("proof_split_scanner")).toMatchObject({
        experienceId: "exp_linden_lead",
        employerName: "Linden Freight",
        roleTitle: "Principal Platform Engineer",
      });
      expect(byId.get("proof_linden_carriers")).toMatchObject({
        experienceId: "exp_linden_lead",
        employerName: "Linden Freight",
        roleTitle: "Principal Platform Engineer",
      });
      expect(byId.get("proof_linden_defects")).toMatchObject({
        experienceId: "exp_linden_qa",
        employerName: "Linden Freight",
        roleTitle: "Quality Operations Lead",
      });
      expect(byId.get("proof_kestrel_uptime")).toMatchObject({
        experienceId: "exp_kestrel_ops",
        employerName: "Kestrel Health",
        roleTitle: "Reliability Consultant",
      });

      // Ambiguous row stays NULL; explicit row stays untouched.
      expect(byId.get("proof_ambiguous_pipeline")).toMatchObject({
        experienceId: null,
        employerName: null,
        roleTitle: null,
      });
      expect(byId.get("proof_explicit_preserved")).toMatchObject({
        experienceId: null,
        employerName: "External Advisory",
        roleTitle: null,
      });

      const metaAfter = upgraded.db
        .prepare(
          "SELECT migrated, version FROM profile_proof_bank_provenance_meta WHERE id = 1",
        )
        .get() as { migrated: number; version: number } | undefined;
      expect(metaAfter).toEqual({
        migrated: 1,
        version: PROOF_BANK_BACKFILL_VERSION,
      });

      // Clearing provenance after v2 backfill must stay NULL across subsequent restarts.
      const upgradedProfileStore = createProfileStore(upgraded);
      const scannerRecord = upgradedProfileStore.records.get(
        "proofBank",
        "proof_split_scanner",
      );
      if (!scannerRecord || scannerRecord.collection !== "proofBank") {
        throw new Error("Expected proof_split_scanner record");
      }
      upgradedProfileStore.records.upsert({
        collection: "proofBank",
        record: {
          ...scannerRecord.record,
          experienceId: null,
          employerName: null,
          roleTitle: null,
        },
      });
      upgraded.close();

      const reopened = openJobStore(file);
      const afterRestart = createProfileStore(reopened)
        .read()
        .proofBank.find((entry) => entry.id === "proof_split_scanner");
      expect(afterRestart).toMatchObject({
        experienceId: null,
        employerName: null,
        roleTitle: null,
      });
      reopened.close();
    });
  });
});
