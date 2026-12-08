import { describe, expect, test } from "vitest";
import {
  ResumeImportFieldCandidateSchema,
  type CandidateProfile,
} from "@nestor/contracts";
import { createResumeExtraction, createSeed } from "../test-fixtures";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
import { reconcileCandidates } from "./resume-import-reconciliation";
import { mergeResumeExtractionIntoWorkspace } from "./profile-merge";

function savedProfile(): CandidateProfile {
  const profile = createSeed().profile;
  return {
    ...profile,
    email: "synthetic@example.test",
    phone: "+49 555 0100",
    portfolioUrl: "https://portfolio.example.test",
    linkedinUrl: "https://linkedin.example.test/synthetic",
    githubUrl: "https://github.example.test/synthetic",
    personalWebsiteUrl: "https://synthetic.example.test",
    applicationIdentity: {
      ...profile.applicationIdentity,
      preferredEmail: "applications@example.test",
      preferredPhone: "+49 555 0101",
    },
    professionalSummary: {
      ...profile.professionalSummary,
      strengths: [
        "systems thinking",
        "mentoring",
        "TypeScript",
        "delivery",
        "design",
        "communication",
        "curiosity",
      ],
      careerThemes: ["Building teams"],
    },
    skills: ["TypeScript", "systems thinking", "SQL"],
    skillGroups: {
      coreSkills: ["SQL"],
      tools: ["Git"],
      languagesAndFrameworks: ["TypeScript"],
      softSkills: ["mentoring"],
      highlightedSkills: ["delivery"],
    },
    proofBank: [
      {
        id: "saved-proof",
        title: "Delivery",
        claim: "Shipped the platform",
        heroMetric: "10 teams",
        supportingContext: "Led delivery",
        experienceId: null,
        employerName: null,
        roleTitle: null,
        roleFamilies: ["engineering"],
        projectIds: ["project-one"],
        linkIds: ["link-one"],
      },
      {
        id: "other-proof",
        title: "Mentoring",
        claim: "Coached engineers",
        heroMetric: null,
        supportingContext: null,
        experienceId: null,
        employerName: null,
        roleTitle: null,
        roleFamilies: [],
        projectIds: [],
        linkIds: [],
      },
    ],
  };
}

const at = "2026-11-06T06:00:00.000Z";
function candidate(section: string, key: string, value: unknown) {
  return ResumeImportFieldCandidateSchema.parse({
    id: `${section}-${key}`,
    runId: "reimport",
    target: { section, key, recordId: null },
    label: key,
    sourceKind: "parser_literal",
    value,
    valuePreview: key,
    evidenceText: key,
    sourceBlockIds: ["block"],
    confidence: 0.99,
    resolution: "auto_applied",
    resolutionReason: "high_confidence_literal_with_direct_evidence",
    createdAt: at,
    resolvedAt: at,
  });
}

function expectSavedFacts(result: CandidateProfile, saved: CandidateProfile) {
  expect(result.professionalSummary.strengths).toEqual(
    expect.arrayContaining(saved.professionalSummary.strengths),
  );
  expect(result.skills).toEqual(expect.arrayContaining(saved.skills));
  for (const key of Object.keys(saved.skillGroups) as Array<
    keyof CandidateProfile["skillGroups"]
  >) {
    expect(result.skillGroups[key]).toEqual(
      expect.arrayContaining(saved.skillGroups[key]),
    );
  }
  for (const savedEntry of saved.proofBank) {
    const entry = result.proofBank.find((entry) => entry.id === savedEntry.id);
    const { roleFamilies, projectIds, linkIds, ...savedFields } = savedEntry;
    expect(entry).toMatchObject(savedFields);
    expect(entry?.roleFamilies).toEqual(expect.arrayContaining(roleFamilies));
    expect(entry?.projectIds).toEqual(expect.arrayContaining(projectIds));
    expect(entry?.linkIds).toEqual(expect.arrayContaining(linkIds));
  }
  for (const key of [
    "email",
    "phone",
    "portfolioUrl",
    "linkedinUrl",
    "githubUrl",
    "personalWebsiteUrl",
  ] as const) {
    expect(result[key]).toBe(saved[key]);
  }
  expect(result.applicationIdentity.preferredEmail).toBe(
    saved.applicationIdentity.preferredEmail,
  );
  expect(result.applicationIdentity.preferredPhone).toBe(
    saved.applicationIdentity.preferredPhone,
  );
}

describe("resume import preserves saved facts", () => {
  test("an empty or unchanged read cannot repartition saved strengths", () => {
    const saved = savedProfile();
    const result = applyResolvedResumeImportCandidatesToWorkspace({
      profile: saved,
      searchPreferences: createSeed().searchPreferences,
      candidates: [],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    });
    expectSavedFacts(result.profile, saved);
  });

  test("a partial repeated read unions skills and preserves all proof and its references", () => {
    const saved = savedProfile();
    const candidates = [
      candidate("skill", "skills", ["TypeScript", "Rust"]),
      candidate("skill", "skillGroups.coreSkills", ["TypeScript"]),
      candidate("skill", "skillGroups.tools", ["Docker"]),
      candidate("skill", "skillGroups.languagesAndFrameworks", ["Rust"]),
      candidate("skill", "skillGroups.softSkills", ["Collaboration"]),
      candidate("skill", "skillGroups.highlightedSkills", [
        "mentoring",
        "TypeScript",
        "Calm under pressure",
      ]),
      candidate("proof_point", "record", {
        ...saved.proofBank[0],
        heroMetric: null,
        supportingContext: null,
        experienceId: null,
        employerName: null,
        roleTitle: null,
        roleFamilies: [],
        projectIds: [],
        linkIds: [],
      }),
      candidate("proof_point", "record", {
        title: "Reliability",
        claim: "Improved service uptime",
        roleFamilies: ["operations"],
      }),
    ];
    const apply = (profile: CandidateProfile) =>
      applyResolvedResumeImportCandidatesToWorkspace({
        profile,
        searchPreferences: createSeed().searchPreferences,
        candidates,
        analysisProviderKind: "deterministic",
        analysisProviderLabel: "Test",
        analysisWarnings: [],
      }).profile;
    const result = apply(saved);
    expectSavedFacts(result, saved);
    expect(result.skills).toContain("Rust");
    expect(result.skillGroups).toMatchObject({
      coreSkills: ["SQL", "TypeScript"],
      tools: ["Git", "Docker"],
      languagesAndFrameworks: ["TypeScript", "Rust"],
      softSkills: ["mentoring", "Collaboration"],
      highlightedSkills: [
        "delivery",
        "mentoring",
        "TypeScript",
        "Calm under pressure",
      ],
    });
    expect(result.proofBank).toHaveLength(3);
    expect(result.proofBank[2]).toMatchObject({
      title: "Reliability",
      claim: "Improved service uptime",
    });
    const repeated = apply(result);
    expectSavedFacts(repeated, saved);
    expect(repeated.skills).toEqual(result.skills);
    expect(repeated.skillGroups).toEqual(result.skillGroups);
    expect(repeated.proofBank).toEqual(result.proofBank);
  });

  test("the direct extraction path preserves contacts and saved lists too", () => {
    const saved = savedProfile();
    const extraction = createResumeExtraction({
      skills: ["TypeScript", "Rust"],
      skillGroups: {
        coreSkills: ["Rust"],
        tools: ["Docker"],
        languagesAndFrameworks: ["Rust"],
        softSkills: ["Collaboration"],
        highlightedSkills: ["Product delivery"],
      },
      professionalSummary: {
        ...createResumeExtraction().professionalSummary,
        strengths: ["mentoring", "TypeScript", "Calm under pressure"],
        careerThemes: ["Product delivery"],
      },
    });
    const result = mergeResumeExtractionIntoWorkspace(
      saved,
      createSeed().searchPreferences,
      extraction,
    ).profile;
    expectSavedFacts(result, saved);
    expect(result.skills).toContain("Rust");
    expect(result.professionalSummary.strengths).toContain(
      "Calm under pressure",
    );
    expect(result.professionalSummary.careerThemes).toEqual([
      "Building teams",
      "Product delivery",
    ]);
  });

  test("null contact candidates cannot clear saved contacts", () => {
    const saved = savedProfile();
    const result = applyResolvedResumeImportCandidatesToWorkspace({
      profile: saved,
      searchPreferences: createSeed().searchPreferences,
      candidates: [
        ...[
          "email",
          "phone",
          "portfolioUrl",
          "linkedinUrl",
          "githubUrl",
          "personalWebsiteUrl",
        ].map((key) => candidate("contact", key, null)),
        candidate("application_identity", "preferredEmail", null),
        candidate("application_identity", "preferredPhone", null),
      ],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    });
    expectSavedFacts(result.profile, saved);
  });

  test("new proof entries retain distinct IDs across repeated imports with the same title", () => {
    const apply = (profile: CandidateProfile, claim: string) =>
      applyResolvedResumeImportCandidatesToWorkspace({
        profile,
        searchPreferences: createSeed().searchPreferences,
        candidates: [
          candidate("proof_point", "record", { title: "Delivery", claim }),
        ],
        analysisProviderKind: "deterministic",
        analysisProviderLabel: "Test",
        analysisWarnings: [],
      }).profile;
    const first = apply(savedProfile(), "Released a new service");
    const second = apply(first, "Delivered a migration");
    const repeated = apply(second, "Delivered a migration");
    expectSavedFacts(repeated, savedProfile());
    expect(repeated.proofBank).toEqual(second.proofBank);
    expect(repeated.proofBank).toHaveLength(4);
    expect(new Set(repeated.proofBank.map((entry) => entry.id)).size).toBe(4);
  });

  test("a repeated LinkedIn website candidate cannot erase a saved website", () => {
    const saved = savedProfile();
    const result = applyResolvedResumeImportCandidatesToWorkspace({
      profile: saved,
      searchPreferences: createSeed().searchPreferences,
      candidates: [
        candidate("contact", "personalWebsiteUrl", saved.linkedinUrl),
      ],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    });
    expectSavedFacts(result.profile, saved);
  });

  test("imported proof points persist employer provenance and link matching experiences without guessing unlinked entries", () => {
    const saved = savedProfile();
    const result = applyResolvedResumeImportCandidatesToWorkspace({
      profile: saved,
      searchPreferences: createSeed().searchPreferences,
      candidates: [
        candidate("experience", "record", {
          id: "exp_harbor_import",
          companyName: "Harbor Data L.L.C",
          title: "Database Consultant",
          startDate: "2021-06",
          endDate: "2023-12",
          isCurrent: false,
          achievements: [
            "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by 55%.",
          ],
          skills: ["SQL Server"],
        }),
        candidate("proof_point", "record", {
          title: "Billing query speedup",
          claim:
            "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by 55%.",
          heroMetric: "55% faster queries",
          employerName: "Harbor Data L.L.C",
          roleTitle: "Database Consultant",
        }),
        candidate("proof_point", "record", {
          title: "Unattributed keynote",
          claim: "Spoke at a regional developer conference.",
        }),
      ],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    const harborExp = result.experiences.find(
      (entry) => entry.companyName === "Harbor Data L.L.C",
    );
    expect(harborExp).toBeDefined();

    const harborProof = result.proofBank.find(
      (entry) => entry.title === "Billing query speedup",
    );
    expect(harborProof).toMatchObject({
      experienceId: harborExp!.id,
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
    });

    const unattributedProof = result.proofBank.find(
      (entry) => entry.title === "Unattributed keynote",
    );
    expect(unattributedProof).toMatchObject({
      experienceId: null,
      employerName: null,
      roleTitle: null,
    });
  });

  test("unattributed import candidates never persist inferred employer fields even when text matches an experience bullet", () => {
    const saved = savedProfile();
    const result = applyResolvedResumeImportCandidatesToWorkspace({
      profile: saved,
      searchPreferences: createSeed().searchPreferences,
      candidates: [
        candidate("experience", "record", {
          id: "exp_harbor_inferred_test",
          companyName: "Harbor Data L.L.C",
          title: "Database Consultant",
          startDate: "2021-06",
          endDate: "2023-12",
          isCurrent: false,
          achievements: [
            "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by 55%.",
          ],
          skills: ["SQL Server"],
        }),
        candidate("proof_point", "record", {
          title: "Unlinked billing speedup",
          claim:
            "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by 55%.",
          heroMetric: "55%",
        }),
      ],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    const unlinkedProof = result.proofBank.find(
      (entry) => entry.title === "Unlinked billing speedup",
    );
    expect(unlinkedProof).toMatchObject({
      experienceId: null,
      employerName: null,
      roleTitle: null,
      projectIds: [],
    });
  });

  test("reconciliation and persistence keep distinct employers and metrics separate and never assign a legacy 90% proof to an incoming 50% employer", () => {
    const saved = savedProfile();
    const withLegacyProof: CandidateProfile = {
      ...saved,
      proofBank: [
        ...saved.proofBank,
        {
          id: "proof_legacy_90",
          title: "Latency reduction",
          claim: "Reduced service latency across core APIs.",
          heroMetric: "90%",
          supportingContext: null,
          experienceId: null,
          employerName: null,
          roleTitle: null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
        {
          id: "proof_legacy_60",
          title: "SQL query tuning",
          claim: "Cut SQL reporting query times by 60%.",
          heroMetric: "60%",
          supportingContext: null,
          experienceId: null,
          employerName: null,
          roleTitle: null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
      ],
    };

    const twoDistinct = [
      candidate("proof_point", "record", {
        title: "Latency reduction",
        claim: "Reduced service latency across core APIs.",
        heroMetric: "50%",
        employerName: "Alpha Cloud",
        roleTitle: "Backend Engineer",
      }),
      candidate("proof_point", "record", {
        title: "Latency reduction",
        claim: "Reduced service latency across core APIs.",
        heroMetric: "75%",
        employerName: "Beta Systems",
        roleTitle: "Staff Engineer",
      }),
      candidate("proof_point", "record", {
        title: "SQL query tuning",
        claim: "Cut SQL reporting query times by 60%.",
        heroMetric: "60%",
        employerName: "Harbor Data L.L.C",
        roleTitle: "Database Consultant",
      }),
    ].map((item, index) => ({
      ...item,
      id: `cand_proof_${index}`,
      target: { ...item.target, recordId: `proof_cand_${index}` },
      resolution: "needs_review" as const,
      resolutionReason: null,
    }));

    const reconciled = reconcileCandidates(
      withLegacyProof,
      createSeed().searchPreferences,
      twoDistinct,
      undefined,
      { readByModel: true },
    );

    // None of the three candidates should be collapsed or rejected as already saved.
    const surviving = reconciled.filter(
      (item) => item.resolution !== "rejected",
    );
    expect(surviving).toHaveLength(3);

    // Persisting accepted candidates keeps saved legacy 90% unlinked, creates
    // distinct 50% @ Alpha and 75% @ Beta records, and enriches matching 60%
    // with Harbor Data provenance.
    const applied = applyResolvedResumeImportCandidatesToWorkspace({
      profile: withLegacyProof,
      searchPreferences: createSeed().searchPreferences,
      candidates: surviving.map((item) => ({
        ...item,
        resolution: "auto_applied",
      })),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    const legacy90 = applied.proofBank.find(
      (entry) => entry.id === "proof_legacy_90",
    );
    expect(legacy90).toMatchObject({
      heroMetric: "90%",
      employerName: null,
      experienceId: null,
    });
    expect(
      applied.proofBank.find(
        (entry) =>
          entry.title === "Latency reduction" &&
          entry.employerName === "Alpha Cloud",
      ),
    ).toMatchObject({
      heroMetric: "50%",
      employerName: "Alpha Cloud",
      roleTitle: "Backend Engineer",
    });
    expect(
      applied.proofBank.find(
        (entry) =>
          entry.title === "Latency reduction" &&
          entry.employerName === "Beta Systems",
      ),
    ).toMatchObject({
      heroMetric: "75%",
      employerName: "Beta Systems",
      roleTitle: "Staff Engineer",
    });
    expect(
      applied.proofBank.find((entry) => entry.id === "proof_legacy_60"),
    ).toMatchObject({
      heroMetric: "60%",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
    });
  });

  test("import never merges Alpha experienceId with Beta employerName, never pulls unverified context metrics into scoped proofs, and never persists similarity-guessed experienceIds", () => {
    const saved = savedProfile();
    const seededProfile: CandidateProfile = {
      ...saved,
      experiences: [
        ...saved.experiences,
        {
          id: "exp_alpha_saved",
          companyName: "Alpha Cloud",
          companyUrl: null,
          title: "Backend Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2021-01",
          endDate: "2023-01",
          isCurrent: false,
          isDraft: false,
          summary: null,
          achievements: ["Cut settlement latency by 30% across checkout APIs."],
          skills: ["SQL"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
        {
          id: "exp_alpha_staff",
          companyName: "Alpha Cloud",
          companyUrl: null,
          title: "Staff Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2023-02",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: null,
          achievements: [
            "Reduced multi-region failover time by 40% across edge nodes.",
          ],
          skills: ["Go"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ],
      proofBank: [
        ...saved.proofBank,
        {
          id: "proof_alpha_by_id",
          title: "Checkout latency win",
          claim: "Cut checkout latency by 35%.",
          heroMetric: "35%",
          supportingContext: null,
          experienceId: "exp_alpha_saved",
          employerName: null,
          roleTitle: null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
        {
          id: "proof_unlinked_with_context_dollar",
          title: "Settlement latency win",
          claim: "Cut settlement latency by 30% across checkout APIs.",
          heroMetric: "30%",
          supportingContext: "Saved $2 million annually on cloud compute.",
          experienceId: null,
          employerName: null,
          roleTitle: null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
      ],
    };

    const applied = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: [
        // 1. Incoming Beta proof with identical title/claim/metric must NOT merge onto Alpha's experienceId.
        candidate("proof_point", "record", {
          title: "Checkout latency win",
          claim: "Cut checkout latency by 35%.",
          heroMetric: "35%",
          employerName: "Beta Systems",
          roleTitle: "Platform Engineer",
        }),
        // 2. Incoming employer-scoped 30% proof must NOT merge with unlinked proof carrying `$2 million` in supportingContext.
        candidate("proof_point", "record", {
          title: "Settlement latency win",
          claim: "Cut settlement latency by 30% across checkout APIs.",
          heroMetric: "30%",
          employerName: "Beta Systems",
          roleTitle: "Platform Engineer",
        }),
        // 3. Employer-only proof without roleTitle must NOT persist a similarity-guessed experienceId.
        candidate("proof_point", "record", {
          title: "Edge failover win",
          claim: "Reduced multi-region failover time by 40% across edge nodes.",
          heroMetric: "40%",
          employerName: "Alpha Cloud",
        }),
      ],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    // Saved Alpha proof stays cleanly on Alpha with no Beta name mixed in.
    expect(
      applied.proofBank.find((entry) => entry.id === "proof_alpha_by_id"),
    ).toMatchObject({
      experienceId: "exp_alpha_saved",
      employerName: null,
    });
    // Beta proof is stored as a separate record with no Alpha experienceId.
    expect(
      applied.proofBank.find(
        (entry) =>
          entry.title === "Checkout latency win" &&
          entry.employerName === "Beta Systems",
      ),
    ).toMatchObject({
      experienceId: null,
      employerName: "Beta Systems",
    });
    // Unlinked `$2 million` proof stays untouched and unattributed.
    expect(
      applied.proofBank.find(
        (entry) => entry.id === "proof_unlinked_with_context_dollar",
      ),
    ).toMatchObject({
      employerName: null,
      supportingContext: "Saved $2 million annually on cloud compute.",
    });
    // Incoming Beta 30% proof does NOT inherit `$2 million`.
    const betaSettlement = applied.proofBank.find(
      (entry) =>
        entry.title === "Settlement latency win" &&
        entry.employerName === "Beta Systems",
    );
    expect(betaSettlement).toBeDefined();
    expect(betaSettlement?.supportingContext ?? "").not.toContain("$2 million");
    // Employer-only proof keeps employerName: "Alpha Cloud" and does NOT persist guessed experienceId.
    expect(
      applied.proofBank.find((entry) => entry.title === "Edge failover win"),
    ).toMatchObject({
      experienceId: null,
      employerName: "Alpha Cloud",
      roleTitle: null,
    });
  });

  test("import blocks USD 2000 unlinked context absorption, fuzzy Alpha Beta -> Alpha+Beta link persistence, and case-distinct experienceId collisions", () => {
    const saved = savedProfile();
    const seededProfile: CandidateProfile = {
      ...saved,
      experiences: [
        ...saved.experiences,
        {
          id: "Alpha",
          companyName: "Alpha Corp",
          companyUrl: null,
          title: "Backend Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2022-01",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: null,
          achievements: ["Cut API latency by 30%."],
          skills: ["SQL"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
        {
          id: "alpha",
          companyName: "Other Lowercase Corp",
          companyUrl: null,
          title: "Backend Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2020-01",
          endDate: "2021-12",
          isCurrent: false,
          isDraft: false,
          summary: null,
          achievements: ["Cut API latency by 30%."],
          skills: ["SQL"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
        {
          id: "exp_alpha_plus",
          companyName: "Alpha+Beta",
          companyUrl: null,
          title: "Staff Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2023-01",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: null,
          achievements: ["Led consensus migration."],
          skills: ["Go"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ],
      proofBank: [
        ...saved.proofBank,
        {
          id: "proof_usd_2000_unlinked",
          title: "API latency win",
          claim: "Cut API latency by 30%.",
          heroMetric: "30%",
          supportingContext: "Saved USD 2000 per month on hosting.",
          experienceId: null,
          employerName: null,
          roleTitle: null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
        {
          id: "proof_upper_alpha",
          title: "Case ID win",
          claim: "Cut API latency by 30%.",
          heroMetric: "30%",
          supportingContext: null,
          experienceId: "Alpha",
          employerName: null,
          roleTitle: null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
      ],
    };

    const applied = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: [
        // 1. Incoming Alpha Corp 30% proof must NOT absorb unlinked `USD 2000` context.
        candidate("proof_point", "record", {
          title: "API latency win",
          claim: "Cut API latency by 30%.",
          heroMetric: "30%",
          employerName: "Alpha Corp",
          roleTitle: "Backend Engineer",
        }),
        // 2. Incoming proof with lowercase `experienceId: "alpha"` must NOT collapse onto `"Alpha"`.
        candidate("proof_point", "record", {
          title: "Case ID win",
          claim: "Cut API latency by 30%.",
          heroMetric: "30%",
          experienceId: "alpha",
        }),
        // 3. `Alpha Beta` with matching roleTitle must NOT persist `exp_alpha_plus` (`Alpha+Beta`).
        candidate("proof_point", "record", {
          title: "Consensus migration",
          claim: "Led consensus migration.",
          employerName: "Alpha Beta",
          roleTitle: "Staff Engineer",
        }),
      ],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    const alphaApiProof = applied.proofBank.find(
      (entry) =>
        entry.title === "API latency win" &&
        entry.employerName === "Alpha Corp",
    );
    expect(alphaApiProof).toBeDefined();
    expect(alphaApiProof?.supportingContext ?? "").not.toContain("USD 2000");
    expect(
      applied.proofBank.find((entry) => entry.id === "proof_usd_2000_unlinked"),
    ).toMatchObject({
      employerName: null,
      supportingContext: "Saved USD 2000 per month on hosting.",
    });

    const caseIdProofs = applied.proofBank.filter(
      (entry) => entry.title === "Case ID win",
    );
    expect(caseIdProofs).toHaveLength(2);
    expect(caseIdProofs.map((entry) => entry.experienceId).sort()).toEqual([
      "Alpha",
      "alpha",
    ]);

    expect(
      applied.proofBank.find((entry) => entry.title === "Consensus migration"),
    ).toMatchObject({
      experienceId: null,
      employerName: "Alpha Beta",
      roleTitle: "Staff Engineer",
    });
  });

  test("import keeps role-only proofs unlinked from employerless experiences and preserves case-distinct projectIds and linkIds", () => {
    const saved = savedProfile();
    const seededProfile: CandidateProfile = {
      ...saved,
      experiences: [
        ...saved.experiences,
        {
          id: "exp_employerless_principal",
          companyName: null,
          companyUrl: null,
          title: "Principal Engineer",
          employmentType: "Contract",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2022-01",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: "Independent systems consulting.",
          achievements: ["Reviewed distributed storage designs."],
          skills: ["Go"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ],
      projects: [
        ...saved.projects,
        {
          id: "Alpha",
          name: "Alpha Bench",
          projectType: "Open source",
          summary: "Storage benchmark.",
          role: "Author",
          skills: [],
          outcome: null,
          projectUrl: null,
          repositoryUrl: null,
          caseStudyUrl: null,
        },
        {
          id: "alpha",
          name: "alpha-cli",
          projectType: "Open source",
          summary: "CLI runner.",
          role: "Author",
          skills: [],
          outcome: null,
          projectUrl: null,
          repositoryUrl: null,
          caseStudyUrl: null,
        },
      ],
    };

    const applied = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: [
        candidate("proof_point", "record", {
          title: "Unverified role-only claim",
          claim: "Cut cloud spend by 99%.",
          heroMetric: "99%",
          roleTitle: "Principal Engineer",
        }),
        candidate("proof_point", "record", {
          title: "Case-distinct project links",
          claim: "Published benchmark suite and CLI runner.",
          projectIds: ["Alpha", "alpha"],
          linkIds: ["LinkA", "linka"],
        }),
      ],
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    expect(
      applied.proofBank.find(
        (entry) => entry.title === "Unverified role-only claim",
      ),
    ).toMatchObject({
      experienceId: null,
      employerName: null,
      roleTitle: "Principal Engineer",
    });

    expect(
      applied.proofBank.find(
        (entry) => entry.title === "Case-distinct project links",
      ),
    ).toMatchObject({
      projectIds: ["Alpha", "alpha"],
      linkIds: ["LinkA", "linka"],
    });
  });

  test("import never attaches a saved role-only proof's metrics or context to an employer, and reconciliation retains case-distinct linkIds", () => {
    const saved = savedProfile();
    const seededProfile: CandidateProfile = {
      ...saved,
      experiences: [
        ...saved.experiences,
        {
          id: "exp_orchid_principal",
          companyName: "Orchid",
          companyUrl: null,
          title: "Principal Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2023-01",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: "Led distributed systems.",
          achievements: ["Built billing architecture."],
          skills: ["Go"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ],
      proofBank: [
        ...saved.proofBank,
        {
          id: "proof_role_only_99",
          title: "Billing architecture",
          claim: "Built billing architecture.",
          heroMetric: "99% cost reduction",
          supportingContext: "Independent advisory benchmark.",
          experienceId: null,
          employerName: null,
          roleTitle: "Principal Engineer",
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
        {
          id: "proof_case_link",
          title: "Published benchmark",
          claim: "Published distributed storage benchmark.",
          heroMetric: null,
          supportingContext: null,
          experienceId: null,
          employerName: "Orchid",
          roleTitle: "Principal Engineer",
          roleFamilies: [],
          projectIds: [],
          linkIds: ["LinkA"],
        },
      ],
    };

    const incomingCandidates = [
      // 1. Incoming Orchid proof repeating claim WITHOUT 99% or context must NOT absorb role-only 99% / context.
      candidate("proof_point", "record", {
        title: "Billing architecture",
        claim: "Built billing architecture.",
        employerName: "Orchid",
        roleTitle: "Principal Engineer",
      }),
      // 2. Incoming identical proof adding lowercase `linka` must NOT be rejected as already_matches_workspace_value.
      candidate("proof_point", "record", {
        title: "Published benchmark",
        claim: "Published distributed storage benchmark.",
        employerName: "Orchid",
        roleTitle: "Principal Engineer",
        linkIds: ["linka"],
      }),
    ].map((item, index) => ({
      ...item,
      id: `cand_review4_${index}`,
      target: { ...item.target, recordId: `proof_review4_${index}` },
      resolution: "needs_review" as const,
      resolutionReason: null,
    }));

    const reconciled = reconcileCandidates(
      seededProfile,
      createSeed().searchPreferences,
      incomingCandidates,
      undefined,
      { readByModel: true },
    );
    expect(
      reconciled.find((item) => item.id === "cand_review4_1")?.resolution,
    ).not.toBe("rejected");

    const applied = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: reconciled.map((item) => ({
        ...item,
        resolution: "auto_applied",
      })),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    // Saved role-only proof stays unlinked from Orchid with its 99% intact.
    expect(
      applied.proofBank.find((entry) => entry.id === "proof_role_only_99"),
    ).toMatchObject({
      experienceId: null,
      employerName: null,
      roleTitle: "Principal Engineer",
      heroMetric: "99% cost reduction",
      supportingContext: "Independent advisory benchmark.",
    });
    // Orchid proof is separate and does NOT inherit 99% or supportingContext.
    const orchidProof = applied.proofBank.find(
      (entry) =>
        entry.title === "Billing architecture" &&
        entry.employerName === "Orchid",
    );
    expect(orchidProof).toMatchObject({
      experienceId: "exp_orchid_principal",
      employerName: "Orchid",
      roleTitle: "Principal Engineer",
      heroMetric: null,
      supportingContext: null,
    });
    // Case-distinct link ID survives reconciliation AND merge.
    expect(
      applied.proofBank.find((entry) => entry.id === "proof_case_link"),
    ).toMatchObject({
      linkIds: ["LinkA", "linka"],
    });
  });

  test("same-run reconciliation preserves case-distinct linkIds across duplicate proof candidates", () => {
    const seededProfile = savedProfile();
    const sameRunCandidates = [
      candidate("proof_point", "record", {
        title: "Same-run case links",
        claim: "Shipped zero-downtime migration toolkit.",
        employerName: "Orchid",
        roleTitle: "Staff Engineer",
        linkIds: ["LinkA"],
      }),
      candidate("proof_point", "record", {
        title: "Same-run case links",
        claim: "Shipped zero-downtime migration toolkit.",
        employerName: "Orchid",
        roleTitle: "Staff Engineer",
        linkIds: ["linka"],
      }),
    ].map((item, index) => ({
      ...item,
      id: `cand_samerun_${index}`,
      target: { ...item.target, recordId: `proof_samerun_${index}` },
      resolution: "needs_review" as const,
      resolutionReason: null,
    }));

    const reconciled = reconcileCandidates(
      seededProfile,
      createSeed().searchPreferences,
      sameRunCandidates,
      undefined,
      { readByModel: true },
    );

    const winners = reconciled.filter((item) => item.resolution !== "rejected");
    expect(winners).toHaveLength(1);
    expect(winners[0]?.value).toMatchObject({
      linkIds: ["LinkA", "linka"],
    });

    const applied = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: winners.map((item) => ({
        ...item,
        resolution: "auto_applied",
      })),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    expect(
      applied.proofBank.find((entry) => entry.title === "Same-run case links"),
    ).toMatchObject({
      linkIds: ["LinkA", "linka"],
    });
  });

  test("import never attaches employer+role metrics onto an earlier stint's experienceId when the same role was held twice", () => {
    const saved = savedProfile();
    const seededProfile: CandidateProfile = {
      ...saved,
      experiences: [
        ...saved.experiences,
        {
          id: "exp_orchid_stint_1",
          companyName: "Orchid",
          companyUrl: null,
          title: "Staff Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2020-01",
          endDate: "2021-12",
          isCurrent: false,
          isDraft: false,
          summary: "Earlier stint.",
          achievements: ["Improved deploy reliability."],
          skills: ["Go"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
        {
          id: "exp_orchid_stint_2",
          companyName: "Orchid",
          companyUrl: null,
          title: "Staff Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2023-06",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: "Return stint.",
          achievements: ["Improved deploy reliability."],
          skills: ["Go"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ],
      proofBank: [
        ...saved.proofBank,
        {
          id: "proof_earlier_stint",
          title: "Deploy reliability",
          claim: "Improved deploy reliability.",
          heroMetric: null,
          supportingContext: null,
          experienceId: "exp_orchid_stint_1",
          employerName: null,
          roleTitle: null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
      ],
    };

    const incomingMetric = [
      {
        ...candidate("proof_point", "record", {
          title: "Deploy reliability",
          claim: "Improved deploy reliability.",
          supportingContext: "Cut rollback time by 50%.",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
        }),
        id: "cand_repeat_stint_metric",
        target: {
          section: "proof_point" as const,
          key: "record",
          recordId: "proof_repeat_stint_metric",
        },
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
    ];

    const reconciledMetric = reconcileCandidates(
      seededProfile,
      createSeed().searchPreferences,
      incomingMetric,
      undefined,
      { readByModel: true },
    );
    expect(reconciledMetric[0]?.resolution).not.toBe("rejected");

    const afterMetric = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: reconciledMetric.map((item) => ({
        ...item,
        resolution: "auto_applied",
      })),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    // Earlier stint stays untouched without the unscoped 50% context.
    expect(
      afterMetric.proofBank.find((entry) => entry.id === "proof_earlier_stint"),
    ).toMatchObject({
      experienceId: "exp_orchid_stint_1",
      supportingContext: null,
      linkIds: [],
    });
    // Incoming 50% context is stored separately without pinning to either stint.
    expect(
      afterMetric.proofBank.find(
        (entry) =>
          entry.title === "Deploy reliability" &&
          entry.supportingContext === "Cut rollback time by 50%.",
      ),
    ).toMatchObject({
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Staff Engineer",
      supportingContext: "Cut rollback time by 50%.",
    });

    // Separately, importing the same claim with ONLY a new linkId must also
    // stay off the earlier stint and persist as its own employer-level proof.
    const incomingLinkOnly = [
      {
        ...candidate("proof_point", "record", {
          title: "Deploy reliability",
          claim: "Improved deploy reliability.",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
          linkIds: ["link_stint_2"],
        }),
        id: "cand_repeat_stint_link",
        target: {
          section: "proof_point" as const,
          key: "record",
          recordId: "proof_repeat_stint_link",
        },
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
    ];

    const reconciledLink = reconcileCandidates(
      seededProfile,
      createSeed().searchPreferences,
      incomingLinkOnly,
      undefined,
      { readByModel: true },
    );
    expect(reconciledLink[0]?.resolution).not.toBe("rejected");

    const afterLink = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: reconciledLink.map((item) => ({
        ...item,
        resolution: "auto_applied",
      })),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    expect(
      afterLink.proofBank.find((entry) => entry.id === "proof_earlier_stint"),
    ).toMatchObject({
      experienceId: "exp_orchid_stint_1",
      linkIds: [],
    });
    expect(
      afterLink.proofBank.find(
        (entry) =>
          entry.title === "Deploy reliability" &&
          entry.linkIds.includes("link_stint_2"),
      ),
    ).toMatchObject({
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Staff Engineer",
      linkIds: ["link_stint_2"],
    });

    // Same-run reconciliation with BOTH a stint-1-pinned candidate AND an
    // ambiguous employer+role-only candidate must keep them separate and never
    // copy exp_orchid_stint_1 onto the employer+role-only candidate.
    const sameRunAmbiguous = [
      {
        ...candidate("proof_point", "record", {
          title: "Canary rollout",
          claim: "Rolled out automated canary verification.",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
        }),
        id: "cand_samerun_unscoped",
        target: {
          section: "proof_point" as const,
          key: "record",
          recordId: "proof_samerun_unscoped",
        },
        confidence: 0.95,
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
      {
        ...candidate("proof_point", "record", {
          title: "Canary rollout",
          claim: "Rolled out automated canary verification.",
          experienceId: "exp_orchid_stint_1",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
        }),
        id: "cand_samerun_stint1",
        target: {
          section: "proof_point" as const,
          key: "record",
          recordId: "proof_samerun_stint1",
        },
        confidence: 0.8,
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
    ];

    const reconciledSameRun = reconcileCandidates(
      seededProfile,
      createSeed().searchPreferences,
      sameRunAmbiguous,
      undefined,
      { readByModel: true },
    );
    const survivingSameRun = reconciledSameRun.filter(
      (item) => item.resolution !== "rejected",
    );
    expect(survivingSameRun).toHaveLength(2);
    expect(
      survivingSameRun.find((item) => item.id === "cand_samerun_unscoped")
        ?.value,
    ).toMatchObject({
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Staff Engineer",
    });

    const afterSameRun = applyResolvedResumeImportCandidatesToWorkspace({
      profile: seededProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: survivingSameRun.map((item) => ({
        ...item,
        resolution: "auto_applied",
      })),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    const canaryProofs = afterSameRun.proofBank.filter(
      (entry) => entry.title === "Canary rollout",
    );
    expect(canaryProofs).toHaveLength(2);
    expect(
      canaryProofs.some(
        (entry) =>
          entry.experienceId === null &&
          entry.employerName === "Orchid" &&
          entry.roleTitle === "Staff Engineer",
      ),
    ).toBe(true);
    expect(
      canaryProofs.some((entry) => entry.experienceId === "exp_orchid_stint_1"),
    ).toBe(true);
  });

  test("keeps employer+role-only proofs separate when a second stint for the same employer+role arrives in the same import", () => {
    const base = savedProfile();
    const singleStintProfile: CandidateProfile = {
      ...base,
      experiences: [
        {
          id: "exp_orchid_stint_1",
          companyName: "Orchid",
          companyUrl: null,
          title: "Staff Engineer",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2020-01",
          endDate: "2021-12",
          isCurrent: false,
          isDraft: false,
          summary: "Earlier Orchid stint.",
          achievements: ["Cut deploy rollbacks by 40%."],
          skills: ["TypeScript"],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ],
      proofBank: [
        {
          id: "proof_stint_1",
          title: "Deploy reliability",
          claim: "Cut deploy rollbacks by 40%.",
          heroMetric: "40%",
          supportingContext: null,
          experienceId: "exp_orchid_stint_1",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
      ],
    };

    const incomingCandidates = [
      {
        ...candidate("experience", "record", {
          companyName: "Orchid",
          title: "Staff Engineer",
          startDate: "2023-06",
          endDate: null,
          isCurrent: true,
          summary: "Returned to Orchid for platform reliability.",
          achievements: ["Cut deploy rollbacks by 40%."],
          skills: ["TypeScript"],
        }),
        id: "cand_incoming_stint_2",
        target: {
          section: "experience" as const,
          key: "record",
          recordId: "exp_orchid_stint_2",
        },
        confidence: 0.95,
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
      {
        ...candidate("proof_point", "record", {
          title: "Deploy reliability",
          claim: "Cut deploy rollbacks by 40%.",
          heroMetric: "40%",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
          linkIds: ["link_stint_2"],
        }),
        id: "cand_incoming_unscoped_proof",
        target: {
          section: "proof_point" as const,
          key: "record",
          recordId: "proof_incoming_unscoped",
        },
        confidence: 0.9,
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
      {
        ...candidate("proof_point", "record", {
          title: "Incident drills",
          claim: "Ran quarterly failover drills across regions.",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
        }),
        id: "cand_incoming_drill_unscoped",
        target: {
          section: "proof_point" as const,
          key: "record",
          recordId: "proof_drill_unscoped",
        },
        confidence: 0.95,
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
      {
        ...candidate("proof_point", "record", {
          title: "Incident drills",
          claim: "Ran quarterly failover drills across regions.",
          experienceId: "exp_orchid_stint_1",
          employerName: "Orchid",
          roleTitle: "Staff Engineer",
        }),
        id: "cand_incoming_drill_stint1",
        target: {
          section: "proof_point" as const,
          key: "record",
          recordId: "proof_drill_stint1",
        },
        confidence: 0.85,
        resolution: "needs_review" as const,
        resolutionReason: null,
      },
    ];

    const reconciled = reconcileCandidates(
      singleStintProfile,
      createSeed().searchPreferences,
      incomingCandidates,
      undefined,
      { readByModel: true },
    );

    // Incoming employer+role-only proof matching saved Stint 1's claim must NOT
    // be silently rejected as already_matches_workspace_value when Stint 2 is
    // arriving in the same import, and the two same-run drill proofs must NOT
    // collapse onto Stint 1.
    const surviving = reconciled.filter(
      (item) => item.resolution !== "rejected",
    );
    expect(surviving.map((item) => item.id).sort()).toEqual([
      "cand_incoming_drill_stint1",
      "cand_incoming_drill_unscoped",
      "cand_incoming_stint_2",
      "cand_incoming_unscoped_proof",
    ]);
    expect(
      surviving.find((item) => item.id === "cand_incoming_drill_unscoped")
        ?.value,
    ).toMatchObject({
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Staff Engineer",
    });

    // Accepting the proof BEFORE accepting pending Stint 2 must still keep
    // Stint 1 untouched and leave the new proof with experienceId: null.
    const proofAcceptedFirst = applyResolvedResumeImportCandidatesToWorkspace({
      profile: singleStintProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: surviving.map((item) =>
        item.id === "cand_incoming_unscoped_proof"
          ? { ...item, resolution: "auto_applied" as const }
          : { ...item, resolution: "needs_review" as const },
      ),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    expect(
      proofAcceptedFirst.proofBank.find(
        (entry) => entry.id === "proof_stint_1",
      ),
    ).toMatchObject({
      experienceId: "exp_orchid_stint_1",
      linkIds: [],
    });
    expect(
      proofAcceptedFirst.proofBank.find((entry) =>
        entry.linkIds.includes("link_stint_2"),
      ),
    ).toMatchObject({
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Staff Engineer",
      linkIds: ["link_stint_2"],
    });

    // Accepting both Stint 2 and all proofs adds Stint 2 and preserves distinct
    // stint-pinned and employer+role-only proofs without collapsing them.
    const allAccepted = applyResolvedResumeImportCandidatesToWorkspace({
      profile: singleStintProfile,
      searchPreferences: createSeed().searchPreferences,
      candidates: surviving.map((item) => ({
        ...item,
        resolution: "auto_applied" as const,
      })),
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Test",
      analysisWarnings: [],
    }).profile;

    expect(allAccepted.experiences).toHaveLength(2);
    expect(
      allAccepted.proofBank.filter(
        (entry) => entry.title === "Deploy reliability",
      ),
    ).toHaveLength(2);
    expect(
      allAccepted.proofBank.find((entry) => entry.id === "proof_stint_1"),
    ).toMatchObject({
      experienceId: "exp_orchid_stint_1",
      linkIds: [],
    });
    expect(
      allAccepted.proofBank.find((entry) =>
        entry.linkIds.includes("link_stint_2"),
      ),
    ).toMatchObject({
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Staff Engineer",
      linkIds: ["link_stint_2"],
    });
    const drillProofs = allAccepted.proofBank.filter(
      (entry) => entry.title === "Incident drills",
    );
    expect(drillProofs).toHaveLength(2);
    expect(
      drillProofs.some(
        (entry) =>
          entry.experienceId === null &&
          entry.employerName === "Orchid" &&
          entry.roleTitle === "Staff Engineer",
      ),
    ).toBe(true);
    expect(
      drillProofs.some((entry) => entry.experienceId === "exp_orchid_stint_1"),
    ).toBe(true);

    // Reused positional recordId ("experience_1") from two readers describing
    // different roles must not drop Stint 2 regardless of candidate ordering.
    const collidingOtherRole = {
      ...candidate("experience", "record", {
        companyName: "Cedar Labs",
        title: "Backend Engineer",
        startDate: "2018-01",
        endDate: "2019-12",
        isCurrent: false,
      }),
      id: "cand_other_role_pos1",
      target: {
        section: "experience" as const,
        key: "record",
        recordId: "experience_1",
      },
      confidence: 0.9,
      resolution: "needs_review" as const,
      resolutionReason: null,
    };
    const collidingStint2 = {
      ...incomingCandidates[0]!,
      id: "cand_stint2_pos1",
      target: {
        section: "experience" as const,
        key: "record",
        recordId: "experience_1",
      },
    };
    const collidingProof = {
      ...incomingCandidates[1]!,
      id: "cand_proof_pos1_check",
    };

    for (const ordered of [
      [collidingOtherRole, collidingStint2, collidingProof],
      [collidingStint2, collidingOtherRole, collidingProof],
    ]) {
      const reconciledOrdered = reconcileCandidates(
        singleStintProfile,
        createSeed().searchPreferences,
        ordered,
        undefined,
        { readByModel: true },
      );
      expect(
        reconciledOrdered.find((item) => item.id === "cand_proof_pos1_check")
          ?.resolution,
      ).not.toBe("rejected");
    }
  });
});
