import { describe, expect, it } from "vitest";
import {
  CandidateProfileSchema,
  formatProofBankForModel,
  resolveProofBankProvenance,
  UNATTRIBUTED_PROOF_PROVENANCE_NOTE,
} from "./index";

function createMultiEmployerProfile() {
  return CandidateProfileSchema.parse({
    id: "synthetic-candidate",
    fullName: "Jordan Rivera",
    firstName: "Jordan",
    lastName: "Rivera",
    email: "jordan@example.test",
    yearsExperience: 6,
    baseResume: {
      id: "resume-1",
      fileName: "jordan.pdf",
      uploadedAt: "2026-11-01T10:00:00.000Z",
    },
    experiences: [
      {
        id: "exp_current_northwind",
        companyName: "Northwind Commerce",
        title: "Senior Full-Stack Engineer",
        startDate: "2024-01",
        isCurrent: true,
        summary: "Builds storefront checkout services and React dashboards.",
        achievements: [
          "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
          "Led rollout of automated Playwright checks across storefront releases.",
        ],
      },
      {
        id: "exp_prior_harbor",
        companyName: "Harbor Data L.L.C",
        title: "Database Consultant",
        startDate: "2021-06",
        endDate: "2023-12",
        summary:
          "Modernized relational reporting pipelines for enterprise clients.",
        achievements: [
          "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query response times by up to 55%.",
          "Reduced weekly ETL batch runtimes from 4 hours to 45 minutes.",
        ],
      },
      {
        id: "exp_earlier_harbor",
        companyName: "Harbor Data L.L.C",
        title: "Backend Developer",
        startDate: "2019-09",
        endDate: "2021-05",
        summary: "Built customer billing APIs and onboarding workflows.",
        achievements: [
          "Delivered multi-tenant webhook ingestion for partner accounting integrations.",
        ],
      },
    ],
    projects: [
      {
        id: "proj_ledger_cli",
        name: "LedgerBench",
        projectType: "Open source",
        role: "Creator",
        summary:
          "Benchmark harness comparing SQLite WAL throughput across workloads.",
        outcome: "Adopted by 1,200 developers on GitHub.",
      },
    ],
  });
}

describe("proof-bank provenance resolution", () => {
  it("reconciles legacy unlinked proof points to the exact owning employer and role", () => {
    const base = createMultiEmployerProfile();
    const profile = CandidateProfileSchema.parse({
      ...base,
      proofBank: [
        {
          id: "proof_sql_latency",
          title: "Cut critical billing query latency by up to 55%",
          claim:
            "Optimized SQL Server stored procedures and composite indexes, reducing critical billing query response times by up to 55%.",
          heroMetric: "up to 55% faster queries",
          supportingContext:
            "Tuned relational reporting pipelines and execution plans for enterprise billing workloads.",
        },
        {
          id: "proof_checkout_cache",
          title: "Faster checkout hydration",
          claim:
            "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
          heroMetric: "35% lower checkout latency",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "experience",
      explicit: false,
      experienceId: "exp_prior_harbor",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
      label: "Harbor Data L.L.C — Database Consultant",
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "experience",
      explicit: false,
      experienceId: "exp_current_northwind",
      employerName: "Northwind Commerce",
      roleTitle: "Senior Full-Stack Engineer",
      label: "Northwind Commerce — Senior Full-Stack Engineer",
    });
  });

  it("prefers explicit experienceId, employerName, and projectIds over text heuristics", () => {
    const base = createMultiEmployerProfile();
    const profile = CandidateProfileSchema.parse({
      ...base,
      proofBank: [
        {
          id: "proof_explicit_exp",
          title: "Webhook ingestion",
          claim: "Built reliable partner event delivery.",
          experienceId: "exp_earlier_harbor",
        },
        {
          id: "proof_explicit_employer",
          title: "External consulting win",
          claim: "Delivered audit-ready billing exports.",
          employerName: "Cedar Advisory",
          roleTitle: "Independent Advisor",
        },
        {
          id: "proof_explicit_project",
          title: "SQLite WAL benchmark adoption",
          claim: "Reached 1,200 developer users with SQLite WAL benchmarks.",
          projectIds: ["proj_ledger_cli"],
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "experience",
      explicit: true,
      experienceId: "exp_earlier_harbor",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Backend Developer",
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "employer",
      explicit: true,
      experienceId: null,
      employerName: "Cedar Advisory",
      roleTitle: "Independent Advisor",
      label: "Cedar Advisory — Independent Advisor",
    });
    expect(resolved[2]?.provenance).toMatchObject({
      attribution: "project",
      explicit: true,
      experienceId: null,
      employerName: null,
      roleTitle: null,
      projects: [
        { id: "proj_ledger_cli", name: "LedgerBench", role: "Creator" },
      ],
      label: "Project: LedgerBench",
    });
  });

  it("fails closed to unattributed when two different employers plausibly match or nothing matches", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_alpha",
          companyName: "Alpha Cloud",
          title: "Platform Engineer",
          startDate: "2023-01",
          isCurrent: true,
          achievements: [
            "Reduced deployment pipeline runtime by 40% across production services.",
          ],
        },
        {
          id: "exp_beta",
          companyName: "Beta Systems",
          title: "Build Engineer",
          startDate: "2021-01",
          endDate: "2022-12",
          achievements: [
            "Reduced deployment pipeline runtime by 40% across backend services.",
          ],
        },
      ],
      proofBank: [
        {
          id: "proof_ambiguous",
          title: "Faster deployment pipelines",
          claim: "Reduced deployment pipeline runtime by 40% across services.",
          heroMetric: "40% faster deployments",
        },
        {
          id: "proof_standalone",
          title: "Conference workshop",
          claim: "Taught distributed tracing to 80 attendees.",
          heroMetric: "80 attendees",
        },
      ],
    });

    const modelProofBank = formatProofBankForModel(profile);
    expect(modelProofBank).toHaveLength(2);
    for (const entry of modelProofBank) {
      expect(entry.provenance).toEqual({
        attribution: "unattributed",
        label: "Unattributed (no employer or project linked)",
        experienceId: null,
        employerName: null,
        roleTitle: null,
        note: UNATTRIBUTED_PROOF_PROVENANCE_NOTE,
      });
    }
  });

  it("binds at employer level when two roles at the same employer tie", () => {
    const base = createMultiEmployerProfile();
    const profile = CandidateProfileSchema.parse({
      ...base,
      experiences: [
        {
          id: "exp_harbor_1",
          companyName: "Harbor Data L.L.C",
          title: "Database Consultant",
          startDate: "2022-01",
          isCurrent: true,
          achievements: [
            "Automated nightly schema validation for enterprise reporting warehouses.",
          ],
        },
        {
          id: "exp_harbor_2",
          companyName: "Harbor Data L.L.C",
          title: "Backend Developer",
          startDate: "2020-01",
          endDate: "2021-12",
          achievements: [
            "Automated nightly schema validation for enterprise reporting warehouses.",
          ],
        },
      ],
      proofBank: [
        {
          id: "proof_same_employer_tie",
          title: "Nightly schema validation",
          claim:
            "Automated nightly schema validation for enterprise reporting warehouses.",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "employer",
      experienceId: null,
      employerName: "Harbor Data L.L.C",
      roleTitle: null,
      label: "Harbor Data L.L.C",
    });
  });
});
