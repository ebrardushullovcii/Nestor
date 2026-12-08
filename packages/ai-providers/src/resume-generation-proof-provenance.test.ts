import { CandidateProfileSchema } from "@nestor/contracts";
import { describe, expect, it } from "vitest";
import { buildWriterProfileOutline } from "./agent-capabilities";
import { buildDeterministicStructuredResumeDraft } from "./deterministic/tailoring";
import { buildResumeRewriteProposalPrompt } from "./openai-compatible";
import { buildResumeGenerationEvidenceCatalog } from "./resume-generation-grounding";
import {
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "./test-fixtures";

function buildMultiEmployerProfile() {
  return CandidateProfileSchema.parse({
    ...createProfile(),
    experiences: [
      {
        id: "exp_northwind",
        companyName: "Northwind Commerce",
        title: "Senior Full-Stack Engineer",
        startDate: "2024-01",
        isCurrent: true,
        summary: "Builds e-commerce APIs and customer storefront experiences.",
        achievements: [
          "Cut checkout page latency by 35% through edge caching.",
          "Standardized storefront API reliability checks across deployment pipelines.",
        ],
        skills: ["TypeScript", "React", "SQL"],
      },
      {
        id: "exp_harbor",
        companyName: "Harbor Data L.L.C",
        title: "Database Consultant",
        startDate: "2021-06",
        endDate: "2023-12",
        summary: "Optimized relational databases and reporting queries.",
        achievements: [
          "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by up to 55%.",
        ],
        skills: ["SQL Server", "C#"],
      },
    ],
    projects: [
      {
        id: "proj_ledger",
        name: "LedgerBench",
        role: "Creator",
        summary: "SQLite WAL benchmarking suite.",
        outcome: "Used by 1,200 developers.",
        skills: ["SQLite", "TypeScript"],
      },
    ],
    proofBank: [
      {
        id: "proof_harbor_sql",
        title: "Billing query optimization",
        claim:
          "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by up to 55%.",
        heroMetric: "up to 55% faster queries",
        supportingContext:
          "Rebuilt execution plans for high-volume billing reports at peak month-end load.",
      },
      {
        id: "proof_project_bench",
        title: "WAL benchmark adoption",
        claim: "Reached 1,200 developers with LedgerBench.",
        projectIds: ["proj_ledger"],
      },
      {
        id: "proof_unattributed",
        title: "Storefront API reliability mentoring",
        claim:
          "Coached engineers on storefront API reliability checks and incident drills.",
        supportingContext:
          "Unlinked workshop notes that must never be attached to an employer role.",
      },
    ],
  });
}

describe("resume generation proof-bank employer provenance", () => {
  it("attaches employer, project, and unattributed provenance to every proof item in groundingEvidence and writer outline", () => {
    const profile = buildMultiEmployerProfile();
    const input = {
      profile,
      job: createJobPosting(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      resumeText: profile.baseResume.textContent,
    };

    const catalog = buildResumeGenerationEvidenceCatalog(input);
    const sqlClaim = catalog.find(
      (item) => item.id === "proof:proof_harbor_sql:claim",
    );
    const sqlMetric = catalog.find(
      (item) => item.id === "proof:proof_harbor_sql:heroMetric",
    );
    expect(sqlClaim?.provenance).toMatchObject({
      attribution: "experience",
      experienceId: "exp_harbor",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
      label: "Harbor Data L.L.C — Database Consultant",
    });
    expect(sqlMetric?.provenance).toEqual(sqlClaim?.provenance);

    const projectClaim = catalog.find(
      (item) => item.id === "proof:proof_project_bench:claim",
    );
    expect(projectClaim?.provenance).toMatchObject({
      attribution: "project",
      employerName: null,
      label: "Project: LedgerBench",
      projects: [{ id: "proj_ledger", name: "LedgerBench", role: "Creator" }],
    });

    const unattributedClaim = catalog.find(
      (item) => item.id === "proof:proof_unattributed:claim",
    );
    expect(unattributedClaim?.provenance).toMatchObject({
      attribution: "unattributed",
      employerName: null,
      experienceId: null,
      label: "Unattributed (no employer or project linked)",
    });
    expect(unattributedClaim?.provenance?.note).toContain("Do not attribute");

    const outline = buildWriterProfileOutline(profile, {
      textContent: profile.baseResume.textContent,
    });
    expect(outline.proofBank).toMatchObject([
      {
        id: "proof_harbor_sql",
        provenance: {
          experienceId: "exp_harbor",
          employerName: "Harbor Data L.L.C",
        },
      },
      {
        id: "proof_project_bench",
        provenance: {
          attribution: "project",
          employerName: null,
        },
      },
      {
        id: "proof_unattributed",
        provenance: {
          attribution: "unattributed",
          employerName: null,
        },
      },
    ]);
  });

  it("applies employer-scoped proof provenance guidance uniformly across all tailoring modes (ADR 0018)", () => {
    for (const mode of ["conservative", "balanced", "aggressive"] as const) {
      const prompt = buildResumeRewriteProposalPrompt(mode);
      expect(prompt).toContain(
        "may cite a proof:* item only when its provenance links it to that exact experience or project",
      );
      expect(prompt).toContain(
        "Never transfer a metric or achievement across employers or projects",
      );
    }
  });

  it("prevents deterministic tailoring from attaching another employer's or unattributed proof context to a role", () => {
    const profile = buildMultiEmployerProfile();
    // Explicitly link a proof with storefront vocabulary to Harbor so overlap alone cannot cross employers.
    profile.proofBank.push(
      CandidateProfileSchema.parse({
        ...profile,
        proofBank: [
          {
            id: "proof_cross_employer_trap",
            title: "Storefront API reliability",
            claim:
              "Standardized storefront API reliability checks across deployment pipelines.",
            supportingContext:
              "HARBOR_ONLY_SUPPORTING_CONTEXT that must never leak onto Northwind Commerce.",
            experienceId: "exp_harbor",
          },
        ],
      }).proofBank[0]!,
    );

    const draft = buildDeterministicStructuredResumeDraft({
      profile,
      job: createJobPosting(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      resumeText: profile.baseResume.textContent,
    });

    const northwindEntry = draft.experienceEntries.find(
      (entry) => entry.profileRecordId === "exp_northwind",
    );
    expect(northwindEntry).toBeDefined();
    expect(northwindEntry!.bullets.join(" ")).not.toContain(
      "HARBOR_ONLY_SUPPORTING_CONTEXT",
    );
    expect(northwindEntry!.bullets.join(" ")).not.toContain(
      "Unlinked workshop notes",
    );
  });
});
