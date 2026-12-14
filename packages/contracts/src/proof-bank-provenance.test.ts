import { describe, expect, it } from "vitest";
import {
  CandidateProfileSchema,
  extractMetricTokens,
  formatProofBankForModel,
  INFERRED_PROOF_PROVENANCE_NOTE,
  MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
  MISSING_PROJECT_PROVENANCE_NOTE,
  resolveProofBankProvenance,
  resolveProofEntryProvenance,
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
  it("keeps repeated evidence scoped to each proof and picks up edits between calls", () => {
    const claim = "Reduced checkout latency by 35% using edge caching.";
    const proof = { title: "Checkout latency", claim };
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        { id: "a", companyName: "Orchid", achievements: [claim, claim] },
        { id: "b", companyName: "Orchid Labs", achievements: [claim] },
      ],
      projects: [{ id: "p", name: "Cart", outcome: claim }],
      proofBank: [
        { ...proof, id: "a-only", employerName: "Orchid" },
        { ...proof, id: "open" },
        { ...proof, id: "project", projectIds: ["p"] },
        { ...proof, id: "b-only", employerName: "Orchid Labs" },
      ],
    });

    const resolveIndividually = () =>
      profile.proofBank.map((entry) => ({
        entry,
        provenance: resolveProofEntryProvenance(entry, profile),
      }));
    const resolved = resolveProofBankProvenance(profile);
    expect(resolved).toStrictEqual(resolveIndividually());
    expect(resolved.map(({ provenance }) => provenance.attribution)).toEqual([
      "experience",
      "unattributed",
      "project",
      "experience",
    ]);
    expect(resolved.map(({ provenance }) => provenance.experienceId)).toEqual([
      "a",
      null,
      null,
      "b",
    ]);

    profile.experiences[0]!.isDraft = true;
    profile.projects[0]!.outcome = null;
    profile.projects[0]!.name = "Renamed cart";
    profile.proofBank.reverse();

    expect(resolveProofBankProvenance(profile)).toStrictEqual(
      resolveIndividually(),
    );
    expect(formatProofBankForModel(profile)).toMatchObject([
      { id: "b-only", provenance: { experienceId: "b" } },
      { id: "project", provenance: { projects: [{ name: "Renamed cart" }] } },
      { id: "open", provenance: { experienceId: "b", source: "inferred" } },
      { id: "a-only", provenance: { attribution: "employer" } },
    ]);
  });

  it("reconciles legacy unlinked proof points to the exact owning employer and role", () => {
    const base = createMultiEmployerProfile();
    const profile = CandidateProfileSchema.parse({
      ...base,
      proofBank: [
        {
          id: "proof_sql_latency",
          title: "Database Consultant",
          claim:
            "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query response times by up to 55%.",
          heroMetric: "55%",
          supportingContext:
            "Modernized relational reporting pipelines for enterprise clients.",
        },
        {
          id: "proof_checkout_cache",
          title: "Senior Full-Stack Engineer",
          claim:
            "Cut checkout page latency by 35% by migrating cart hydration to edge caching.",
          heroMetric: "35%",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      explicit: false,
      experienceId: "exp_prior_harbor",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
      label: "Harbor Data L.L.C — Database Consultant",
      note: INFERRED_PROOF_PROVENANCE_NOTE,
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      explicit: false,
      experienceId: "exp_current_northwind",
      employerName: "Northwind Commerce",
      roleTitle: "Senior Full-Stack Engineer",
      label: "Northwind Commerce — Senior Full-Stack Engineer",
      note: INFERRED_PROOF_PROVENANCE_NOTE,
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
      source: "saved",
      explicit: true,
      experienceId: "exp_earlier_harbor",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Backend Developer",
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      explicit: true,
      experienceId: null,
      employerName: "Cedar Advisory",
      roleTitle: "Independent Advisor",
      label: "Cedar Advisory — Independent Advisor",
    });
    expect(resolved[2]?.provenance).toMatchObject({
      attribution: "project",
      source: "saved",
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
        source: "none",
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
          title: "Harbor Data L.L.C",
          claim:
            "Automated nightly schema validation for enterprise reporting warehouses.",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "employer",
      source: "inferred",
      experienceId: null,
      employerName: "Harbor Data L.L.C",
      roleTitle: null,
      label: "Harbor Data L.L.C",
      note: INFERRED_PROOF_PROVENANCE_NOTE,
    });
  });

  it("never treats incidental employer or project mentions as ownership", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_orchid",
          companyName: "Orchid Systems",
          title: "Backend Engineer",
          startDate: "2020-01",
          endDate: "2022-01",
          achievements: ["Maintained legacy billing queues."],
        },
        {
          id: "exp_cedar",
          companyName: "Cedar Labs",
          title: "Staff Engineer",
          startDate: "2022-02",
          isCurrent: true,
          achievements: [
            "Migrated core ledger off Orchid Systems, cutting checkout latency by 45%.",
          ],
        },
      ],
      projects: [
        {
          id: "proj_pulse",
          name: "Pulse",
          summary: "Built a real-time analytics dashboard for operators.",
          outcome: "Used by 40 analysts.",
        },
      ],
      proofBank: [
        {
          id: "proof_migrated_off_orchid",
          title: "Staff Engineer",
          claim:
            "Migrated core ledger off Orchid Systems, cutting checkout latency by 45%.",
          heroMetric: "45%",
        },
        {
          id: "proof_incidental_mention_only",
          title: "Replaced Pulse polling",
          claim:
            "Replaced Pulse polling with event streams to cut batch errors by 70%.",
          heroMetric: "70% fewer errors",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_cedar",
      employerName: "Cedar Labs",
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
      employerName: null,
      projects: [],
    });
  });

  it("rejects metric disagreement (30% vs 10%) and preserves percent/CJK metrics", () => {
    expect([...extractMetricTokens("Cut latency by 30% in 2024")]).toEqual([
      "30%",
      "2024",
    ]);
    expect([...extractMetricTokens("検索クエリを60%高速化")]).toEqual(["60%"]);

    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_ten_percent",
          companyName: "Summit Cloud",
          title: "Platform Engineer",
          startDate: "2022-01",
          isCurrent: true,
          achievements: [
            "Reduced database query latency by 10% across customer billing endpoints.",
          ],
        },
      ],
      proofBank: [
        {
          id: "proof_thirty_percent",
          title: "Database latency win",
          claim:
            "Reduced database query latency by 30% across customer billing endpoints.",
          heroMetric: "30% faster queries",
        },
      ],
    });

    expect(resolveProofBankProvenance(profile)[0]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
      employerName: null,
    });
  });

  it("preserves explicit ownership: conflicting roleTitle, deleted/draft experienceId, unnarrowed employer, and project+roleTitle", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_sole",
          companyName: "Northwind Commerce",
          title: "Backend Engineer",
          startDate: "2023-01",
          isCurrent: true,
          achievements: ["Built warehouse sync workers."],
        },
        {
          id: "exp_draft",
          companyName: "Draft Labs",
          title: "Lead Engineer",
          isDraft: true,
          achievements: ["Cut build times by 50%."],
        },
        {
          id: "exp_other",
          companyName: "Other Corp",
          title: "SRE",
          achievements: ["Cut build times by 50% across CI pipelines."],
        },
      ],
      projects: [
        {
          id: "proj_ledger",
          name: "LedgerBench",
          role: "Maintainer",
          summary: "SQLite WAL benchmark suite.",
        },
      ],
      proofBank: [
        {
          id: "proof_role_conflict",
          title: "Conflicting saved role",
          claim: "Designed internal RPC contracts.",
          employerName: "Northwind Commerce",
          roleTitle: "Staff Architect",
        },
        {
          id: "proof_deleted_exp",
          title: "Deleted experience link",
          claim: "Cut build times by 50% across CI pipelines.",
          heroMetric: "50%",
          experienceId: "exp_deleted_123",
        },
        {
          id: "proof_draft_exp",
          title: "Draft experience link",
          claim: "Cut build times by 50%.",
          heroMetric: "50%",
          experienceId: "exp_draft",
        },
        {
          id: "proof_employer_only_no_overlap",
          title: "Employer-only without achievement overlap",
          claim: "Improved team onboarding handbook.",
          employerName: "Northwind Commerce",
        },
        {
          id: "proof_project_with_role",
          title: "Project with roleTitle",
          claim: "Published benchmark suite used by 1,200 engineers.",
          projectIds: ["proj_ledger"],
          roleTitle: "Creator",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    // Conflicting saved roleTitle is preserved, never overwritten by sole experience title.
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      experienceId: null,
      employerName: "Northwind Commerce",
      roleTitle: "Staff Architect",
    });
    // Deleted experienceId never silently falls back to Other Corp via text overlap.
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
      employerName: null,
      note: MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
    });
    // Draft experienceId is never accepted as confirmed experience.
    expect(resolved[2]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
      employerName: null,
      note: MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
    });
    // Explicit employer without roleTitle requires evidence before narrowing to experienceId.
    expect(resolved[3]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      experienceId: null,
      employerName: "Northwind Commerce",
      roleTitle: null,
    });
    // Project link + roleTitle stays at project scope.
    expect(resolved[4]?.provenance).toMatchObject({
      attribution: "project",
      source: "saved",
      experienceId: null,
      employerName: null,
      roleTitle: "Creator",
      label: "Project: LedgerBench — Creator",
    });
  });

  it("handles punctuation, legal entities, short names, accents, and Japanese achievements accurately", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_a_minus_b",
          companyName: "A-B Systems",
          title: "Engineer",
          achievements: ["Built telemetry ingestion."],
        },
        {
          id: "exp_orchid_llc",
          companyName: "Orchid LLC",
          title: "Backend Engineer",
          achievements: ["Scaled payment queues."],
        },
        {
          id: "exp_orchid_ltd",
          companyName: "Orchid Ltd",
          title: "Platform Engineer",
          achievements: ["Scaled payment queues."],
        },
        {
          id: "exp_hp",
          companyName: "HP",
          title: "Firmware Engineer",
          achievements: ["Cut printer boot latency by 25%."],
        },
        {
          id: "exp_cafe",
          companyName: "Cafe Labs",
          title: "Product Engineer",
          achievements: ["Shipped offline sync."],
        },
        {
          id: "exp_jp",
          companyName: "株式会社オーキッド",
          title: "シニアエンジニア",
          achievements: ["検索クエリを60%高速化し、応答時間を短縮した。"],
        },
      ],
      proofBank: [
        {
          id: "proof_a_plus_b",
          title: "Distinct punctuation",
          claim: "Built telemetry ingestion.",
          employerName: "A+B Systems",
          roleTitle: "Engineer",
        },
        {
          id: "proof_orchid_ambiguous",
          title: "Ambiguous Orchid legal entity",
          claim: "Scaled payment queues.",
          employerName: "Orchid",
        },
        {
          id: "proof_orchid_dotted_llc",
          title: "Dotted legal suffix",
          claim: "Scaled payment queues.",
          employerName: "Orchid, L.L.C.",
          roleTitle: "Backend Engineer",
        },
        {
          id: "proof_short_name",
          title: "Short employer name",
          claim: "Cut printer boot latency by 25%.",
          employerName: "HP",
          roleTitle: "Firmware Engineer",
        },
        {
          id: "proof_accent",
          title: "Equivalent accent",
          claim: "Shipped offline sync.",
          employerName: "Café Labs",
          roleTitle: "Product Engineer",
        },
        {
          id: "proof_jp",
          title: "シニアエンジニア",
          claim: "検索クエリを60%高速化し、応答時間を短縮した。",
          heroMetric: "60%",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    // A+B Systems does NOT bind to A-B Systems.
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "employer",
      experienceId: null,
      employerName: "A+B Systems",
    });
    // Orchid stays at employer scope when both Orchid LLC and Orchid Ltd exist.
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "employer",
      experienceId: null,
      employerName: "Orchid",
    });
    // Orchid, L.L.C. matches Orchid LLC (not Orchid Ltd).
    expect(resolved[2]?.provenance).toMatchObject({
      attribution: "experience",
      source: "saved",
      experienceId: "exp_orchid_llc",
      employerName: "Orchid LLC",
    });
    // Short name HP matches cleanly.
    expect(resolved[3]?.provenance).toMatchObject({
      attribution: "experience",
      source: "saved",
      experienceId: "exp_hp",
      employerName: "HP",
    });
    // Equivalent accent Café Labs matches Cafe Labs.
    expect(resolved[4]?.provenance).toMatchObject({
      attribution: "experience",
      source: "saved",
      experienceId: "exp_cafe",
      employerName: "Cafe Labs",
    });
    // Japanese exact achievement matches 株式会社オーキッド with source: "inferred".
    expect(resolved[5]?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_jp",
      employerName: "株式会社オーキッド",
    });
  });

  it("distinguishes space-separated units, thousand-separated numbers, unit-scoped metrics, unverified context figures, employer-only narrowing source, and dangling projectIds", () => {
    expect([...extractMetricTokens("Cut p99 latency to 30 ms")]).toEqual([
      "30ms",
    ]);
    expect([...extractMetricTokens("Cut job timeout to 30 s")]).toEqual([
      "30s",
    ]);
    expect([...extractMetricTokens("Adopted by 1,200 developers")]).toEqual([
      "1200",
    ]);
    expect([...extractMetricTokens("Saved $2 million on cloud spend")]).toEqual(
      ["usd2m"],
    );
    expect([...extractMetricTokens("Saved USD 2000 on hosting")]).toEqual([
      "usd2000",
    ]);
    expect([...extractMetricTokens("Cut tail latency to 30 ns")]).toEqual([
      "30ns",
    ]);
    expect([...extractMetricTokens("Cut tail latency to 30 µs")]).toEqual([
      "30us",
    ]);

    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_alpha",
          companyName: "Alpha Cloud",
          title: "Backend Engineer",
          startDate: "2022-01",
          endDate: "2023-12",
          achievements: [
            "Rebuilt customer billing API for enterprise accounts.",
            "Cut CI deploy times by 30% across microservices.",
            "Reduced database query latency to 30 s on batch jobs.",
          ],
        },
        {
          id: "exp_alpha_staff",
          companyName: "Alpha Cloud",
          title: "Staff Engineer",
          startDate: "2024-01",
          isCurrent: true,
          achievements: [
            "Reduced payment settlement latency by 30% across European rails.",
          ],
        },
      ],
      projects: [],
      proofBank: [
        // 1. Unrelated achievement in the same role must not donate `30%`.
        {
          id: "proof_cross_achievement",
          title: "Billing API rebuild",
          claim: "Rebuilt customer billing API, cutting latency by 30%.",
          heroMetric: "30%",
        },
        // 2. `30 ms` must never match `30 s`.
        {
          id: "proof_unit_mismatch",
          title: "Sub-30ms queries",
          claim: "Reduced database query latency to 30 ms on batch jobs.",
          heroMetric: "30 ms",
        },
        // 3. Unverified `$2 million` in supportingContext must block employer inference.
        {
          id: "proof_context_metric",
          title: "Settlement latency win",
          claim:
            "Reduced payment settlement latency by 30% across European rails.",
          heroMetric: "30%",
          supportingContext:
            "Also saved $2 million annually on infrastructure spend.",
        },
        // 4. Employer-only narrowing via similarity must stay source: "inferred".
        {
          id: "proof_employer_narrowed",
          title: "Staff Engineer",
          claim:
            "Reduced payment settlement latency by 30% across European rails.",
          heroMetric: "30%",
          employerName: "Alpha Cloud",
        },
        // 5. Dangling deleted projectId must never fall through to employer inference.
        {
          id: "proof_dangling_project",
          title: "Deleted project proof",
          claim:
            "Reduced payment settlement latency by 30% across European rails.",
          heroMetric: "30%",
          projectIds: ["proj_deleted_404"],
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
    });
    expect(resolved[2]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
    });
    expect(resolved[3]?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      explicit: false,
      experienceId: "exp_alpha_staff",
      employerName: "Alpha Cloud",
      note: INFERRED_PROOF_PROVENANCE_NOTE,
    });
    expect(resolved[4]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
      employerName: null,
      note: MISSING_PROJECT_PROVENANCE_NOTE,
    });
  });

  it("blocks unverified heroMetrics on verbatim metric-free bullets, cross-achievement corpus donation, and fuzzy Alpha Beta -> Alpha+Beta links", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_db",
          companyName: "Atlas Data",
          title: "Database Engineer",
          achievements: ["Rebuilt relational database indexing pipeline."],
        },
        {
          id: "exp_beta",
          companyName: "Beta Ops",
          title: "Analytics Engineer",
          achievements: [
            "Built operations analytics dashboard for regional managers.",
            "Cut spreadsheet import operations processing to 30 ms.",
          ],
        },
        {
          id: "exp_alpha_plus",
          companyName: "Alpha+Beta",
          title: "Staff Engineer",
          achievements: ["Led distributed consensus rollout."],
        },
        {
          id: "exp_orchid_llc",
          companyName: "Orchid LLC",
          title: "Backend Engineer",
          achievements: ["Maintained billing APIs."],
        },
      ],
      projects: [],
      proofBank: [
        // 1. Verbatim metric-free claim must NOT attribute an unverified 99% heroMetric.
        {
          id: "proof_unverified_hero",
          title: "Indexing pipeline",
          claim: "Rebuilt relational database indexing pipeline.",
          heroMetric: "99% cloud-spend reduction",
        },
        // 2. Dashboard wording from achievement 1 + 30 ms from achievement 2 must stay unattributed.
        {
          id: "proof_corpus_stitch",
          title: "Dashboard speed",
          claim:
            "Cut operations analytics dashboard processing to 30 ms for regional managers.",
          heroMetric: "30 ms",
        },
        // 3. `Alpha Beta` must NEVER match `Alpha+Beta`.
        {
          id: "proof_alpha_space_beta",
          title: "Consensus rollout",
          claim: "Led distributed consensus rollout.",
          employerName: "Alpha Beta",
          roleTitle: "Staff Engineer",
        },
        // 4. Bare `Orchid` does NOT cross into `Orchid LLC` or `Orchid Labs` on role title alone.
        {
          id: "proof_orchid_alias",
          title: "Billing APIs",
          claim: "Maintained billing APIs.",
          employerName: "Orchid",
          roleTitle: "Backend Engineer",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      experienceId: null,
    });
    expect(resolved[2]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      experienceId: null,
      employerName: "Alpha Beta",
      roleTitle: "Staff Engineer",
    });
    expect(resolved[3]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      explicit: true,
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Backend Engineer",
    });
  });

  it("extracts counted 2000, compound rates (30 MB/s vs 30 MB), suffix currency symbols (2000€), skips year ranges, and blocks Orchid->Orchid Labs and role-only links", () => {
    expect([...extractMetricTokens("Scaled to 2000 users")]).toEqual(["2000"]);
    expect([...extractMetricTokens("Served 2000 read/write requests")]).toEqual(
      ["2000"],
    );
    expect([...extractMetricTokens("in 2,024 of our sites")]).toEqual(["2024"]);
    expect([...extractMetricTokens("from 2,024 to current levels")]).toEqual([
      "2024",
    ]);
    expect([
      ...extractMetricTokens(
        "Increased monthly active users from 2000 to 2024.",
      ),
    ]).toEqual(["2000", "2024"]);
    expect([...extractMetricTokens("Throughput of 30 MB/s")]).toEqual([
      "30mb/s",
    ]);
    expect([...extractMetricTokens("Throughput of 30 MB / s")]).toEqual([
      "30mb/s",
    ]);
    expect([...extractMetricTokens("Throughput of 30 MB/sec")]).toEqual([
      "30mb/s",
    ]);
    expect([...extractMetricTokens("Memory footprint of 30 MB")]).toEqual([
      "30mb",
    ]);
    expect([
      ...extractMetricTokens("Led scaling from 2000 to 2024 users"),
    ]).toEqual(["2000", "2024"]);
    expect([...extractMetricTokens("Served 2000-2024 active users")]).toEqual([
      "2000",
      "2024",
    ]);
    expect([...extractMetricTokens("Saved 2000€ monthly")]).toEqual([
      "eur2000",
    ]);
    expect([...extractMetricTokens("Saved 2000EUR monthly")]).toEqual([
      "eur2000",
    ]);
    expect([...extractMetricTokens("Saved 2000 monthly")]).toEqual(["2000"]);
    expect([...extractMetricTokens("Net revenue change +30%")]).toEqual([
      "+30%",
    ]);
    expect([...extractMetricTokens("Net revenue change -30%")]).toEqual([
      "-30%",
    ]);
    expect([...extractMetricTokens("Net revenue change −30%")]).toEqual([
      "-30%",
    ]);
    expect([...extractMetricTokens("Operating margin shifted -$2M")]).toEqual([
      "-usd2m",
    ]);
    expect([...extractMetricTokens("Operating margin shifted +$2M")]).toEqual([
      "+usd2m",
    ]);
    expect([...extractMetricTokens("Checkout margin - $2M")]).toEqual([
      "-usd2m",
    ]);
    expect([...extractMetricTokens("Partner revenue + $2M")]).toEqual([
      "+usd2m",
    ]);
    expect([...extractMetricTokens("Margin + 2M EUR")]).toEqual(["+eur2m"]);
    expect([...extractMetricTokens("Margin - 2M EUR")]).toEqual(["-eur2m"]);
    expect([...extractMetricTokens("Margin USD+ 2M")]).toEqual(["+usd2m"]);
    expect([...extractMetricTokens("Margin USD- 2M")]).toEqual(["-usd2m"]);
    expect([...extractMetricTokens("Kept checkout errors <5%.")]).toEqual([
      "<5%",
    ]);
    expect([...extractMetricTokens("Kept checkout errors >5%.")]).toEqual([
      ">5%",
    ]);
    expect([...extractMetricTokens("Sub-30ms response time")]).toEqual([
      "30ms",
    ]);

    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_orchid_labs",
          companyName: "Orchid Labs",
          title: "Backend Engineer",
          achievements: ["Built customer billing APIs."],
        },
        {
          id: "exp_employerless",
          companyName: null,
          title: "Principal Engineer",
          achievements: ["Advised startups on distributed systems."],
        },
        {
          id: "exp_stream",
          companyName: "Streamline IO",
          title: "Systems Engineer",
          achievements: [
            "Reduced ingestion memory footprint to 30 MB on worker nodes.",
            "Scaled multi-tenant message queue to 1500 users.",
            "Led scaling of multi-tenant platform.",
            "Increased monthly active users.",
            "Deployed telemetry collectors across our sites.",
            "Increased checkout service latency by 30% and reduced duplicate payment errors.",
            "Did not cut checkout service latency by 30% without changing billing.",
            "Net revenue change of −30% across checkout flows.",
            "Net revenue change of -25% across partner invoicing.",
          ],
        },
      ],
      projects: [],
      proofBank: [
        // 1. `Orchid` must never be reassigned to `Orchid Labs`.
        {
          id: "proof_orchid_not_labs",
          title: "Billing win",
          claim: "Cut payment errors by 88%.",
          heroMetric: "88%",
          employerName: "Orchid",
          roleTitle: "Backend Engineer",
        },
        // 2. Role-only proof must never auto-link to an employerless experience.
        {
          id: "proof_role_only",
          title: "Architecture win",
          claim: "Cut cloud spend by 99%.",
          heroMetric: "99%",
          roleTitle: "Principal Engineer",
        },
        // 3. `30 MB/s` must never match `30 MB`.
        {
          id: "proof_rate_vs_size",
          title: "Ingestion rate",
          claim:
            "Reduced ingestion memory footprint to 30 MB/s on worker nodes.",
          heroMetric: "30 MB/s",
        },
        // 4. `Scaled to 2000 users` must never match `1500 users`.
        {
          id: "proof_scaled_2000",
          title: "Queue scale",
          claim: "Scaled multi-tenant message queue to 2000 users.",
          heroMetric: "2000 users",
        },
        // 5. `30 MB / s` (spaced slash) must never match `30 MB`.
        {
          id: "proof_spaced_rate_vs_size",
          title: "Spaced ingestion rate",
          claim:
            "Reduced ingestion memory footprint to 30 MB / s on worker nodes.",
          heroMetric: "30 MB / s",
        },
        // 6. `scaling from 2000 to 2024 users` must never match metric-free bullet.
        {
          id: "proof_2000_to_2024_users",
          title: "Platform user scaling",
          claim:
            "Led scaling from 2000 to 2024 users of multi-tenant platform.",
        },
        // 7. `Increased monthly active users from 2000 to 2024.` must never match metric-free bullet.
        {
          id: "proof_mau_2000_to_2024",
          title: "MAU growth",
          claim: "Increased monthly active users from 2000 to 2024.",
        },
        // 8. `in 2,024 of our sites` must never lose 2,024 and match a metric-free bullet.
        {
          id: "proof_2024_sites",
          title: "Telemetry rollout",
          claim: "Deployed telemetry collectors in 2,024 of our sites.",
        },
        // 9. `from 2,024 to current levels` must never lose 2,024 and match a metric-free bullet.
        {
          id: "proof_2024_to_current",
          title: "Platform scale",
          claim:
            "Led scaling of multi-tenant platform from 2,024 to current levels.",
        },
        // 10. Opposite outcome direction even with unrelated `reduced` clause must stay unattributed.
        {
          id: "proof_opposite_polarity",
          title: "Checkout latency win",
          claim: "Reduced checkout service latency by 30%.",
          heroMetric: "30%",
        },
        // 11. Negation mismatch even when both sentences share `without changing billing` must stay unattributed.
        {
          id: "proof_negation_conflict",
          title: "Checkout latency note",
          claim:
            "Cut checkout service latency by 30% without changing billing.",
          heroMetric: "30%",
        },
        // 12. Positive `+30%` must NEVER match Unicode negative `−30%`.
        {
          id: "proof_sign_unicode_minus",
          title: "Revenue growth",
          claim: "Net revenue change of +30% across checkout flows.",
          heroMetric: "+30%",
        },
        // 13. Positive `+25%` must NEVER match ASCII negative `-25%`.
        {
          id: "proof_sign_ascii_minus",
          title: "Invoicing growth",
          claim: "Net revenue change of +25% across partner invoicing.",
          heroMetric: "+25%",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      experienceId: null,
      employerName: "Orchid",
      roleTitle: "Backend Engineer",
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      experienceId: null,
      employerName: null,
      roleTitle: "Principal Engineer",
    });
    for (const index of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      expect(resolved[index]?.provenance).toMatchObject({
        attribution: "unattributed",
        source: "none",
        experienceId: null,
      });
    }
  });

  it("blocks supportingContext-only matches, project summary+outcome metric stitching, signed currency flips, Japanese negation, and fuzzy stint tie-breaking", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_contradicted",
          companyName: "Contradict Corp",
          title: "Backend Engineer",
          achievements: [
            "Did not cut checkout latency by 30%.",
            "Reduced duplicate payment errors by 30%.",
          ],
        },
        {
          id: "exp_currency_flip",
          companyName: "Margin Corp",
          title: "Finance Systems Engineer",
          achievements: [
            "Checkout margin -$2M while partner revenue +$2M.",
            "Checkout margin - $2M while partner revenue + $2M.",
            "Checkout margin - 2M EUR.",
            "Checkout margin USD- 2M.",
            "Checkout margin fell by $2M while partner revenue rose by $2M.",
          ],
        },
        {
          id: "exp_no_downtime",
          companyName: "Reliable Cloud",
          title: "SRE",
          summary: "Kept checkout errors <5%.",
          achievements: ["Cut checkout latency by 30% with no downtime."],
        },
        {
          id: "exp_jp_neg",
          companyName: "株式会社テスト",
          title: "エンジニア",
          achievements: ["チェックアウトの遅延を30%削減したとは言えない。"],
        },
        {
          id: "exp_tie_1",
          companyName: "Twin Stints LLC",
          title: "Engineer I",
          startDate: "2020-01",
          endDate: "2021-12",
          summary:
            "Built enterprise reporting pipelines for billing teams with 45% headroom.",
          achievements: ["Cut billing query latency by 45% across warehouses."],
        },
        {
          id: "exp_tie_2",
          companyName: "Twin Stints LLC",
          title: "Engineer II",
          startDate: "2022-01",
          endDate: "2023-12",
          summary: "Maintained storefront templates.",
          achievements: ["Cut billing query latency by 45% across warehouses."],
        },
      ],
      projects: [
        {
          id: "proj_split",
          name: "SplitTool",
          summary: "Built distributed SQLite benchmark runner.",
          outcome: "Cut nightly build runtime by 40%.",
        },
      ],
      proofBank: [
        // 1. Supporting context matching an unrelated 30% bullet must NOT attribute a contradicted claim.
        {
          id: "proof_context_hijack",
          title: "Checkout latency",
          claim: "Cut checkout latency by 30%.",
          heroMetric: "30%",
          supportingContext: "Reduced duplicate payment errors by 30%.",
        },
        // 2. Project outcome's `40%` must NOT stitch onto verbatim project summary.
        {
          id: "proof_project_stitch",
          title: "Benchmark speedup",
          claim: "Built distributed SQLite benchmark runner.",
          heroMetric: "40%",
        },
        // 3. `+$2M` checkout claim must NOT match `-$2M` checkout bullet even when `+$2M` appears for partner revenue.
        {
          id: "proof_signed_currency_flip",
          title: "Checkout margin",
          claim: "Checkout margin +$2M while partner revenue -$2M.",
          heroMetric: "+$2M",
        },
        // 4. Spaced signs `+ $2M` / `- $2M` must NOT match reversed spaced signs.
        {
          id: "proof_spaced_currency_flip",
          title: "Spaced checkout margin",
          claim: "Checkout margin + $2M while partner revenue - $2M.",
          heroMetric: "+ $2M",
        },
        // 5. Contradictory negated supportingContext must NOT inherit employer link just because saved claim says `with no downtime`.
        {
          id: "proof_negated_context_no_downtime",
          title: "Checkout latency",
          claim: "Cut checkout latency by 30% with no downtime.",
          heroMetric: "30%",
          supportingContext: "No reduction in checkout latency.",
        },
        // 6. Contradictory `without reducing` supportingContext must NOT inherit employer link.
        {
          id: "proof_without_reducing_context",
          title: "Checkout latency",
          claim: "Cut checkout latency by 30% with no downtime.",
          heroMetric: "30%",
          supportingContext:
            "The rollout ended without reducing checkout latency.",
        },
        // 7. Reversed-clause supportingContext (`Checkout margin + $2M`) must NOT inherit employer link from partner revenue `+ $2M`.
        {
          id: "proof_reversed_context_currency",
          title: "Checkout margin",
          claim: "Checkout margin - $2M while partner revenue + $2M.",
          supportingContext: "Checkout margin + $2M",
        },
        // 8. Opposite-signed spaced suffix currency heroMetric (`+ 2M EUR` vs `- 2M EUR`) must stay unattributed.
        {
          id: "proof_opposite_spaced_eur_hero",
          title: "Finance Systems Engineer",
          claim: "Checkout margin - 2M EUR.",
          heroMetric: "+ 2M EUR",
        },
        // 9. Post-code signed currency (`USD+ 2M` vs `USD- 2M`) must stay unattributed.
        {
          id: "proof_post_code_sign_flip",
          title: "Finance Systems Engineer",
          claim: "Checkout margin USD- 2M.",
          heroMetric: "USD+ 2M",
        },
        // 10. Comparison operator flip (`>5%` vs `<5%`) in supportingContext must stay unattributed.
        {
          id: "proof_comparison_flip_context",
          title: "SRE",
          claim: "Cut checkout latency by 30% with no downtime.",
          heroMetric: "30%",
          supportingContext: "Kept checkout errors >5%.",
        },
        // 11. Narrative heroMetric contradicting repeated metric (`Checkout margin rose by $2M.` vs `fell by $2M`) must stay unattributed.
        {
          id: "proof_repeated_metric_clause_swap",
          title: "Finance Systems Engineer",
          claim:
            "Checkout margin fell by $2M while partner revenue rose by $2M.",
          heroMetric: "Checkout margin rose by $2M.",
        },
        // 12. Japanese negated achievement must NEVER match affirmative Japanese claim.
        {
          id: "proof_jp_negated",
          title: "エンジニア",
          claim: "チェックアウトの遅延を30%削減した。",
          heroMetric: "30%",
        },
        // 13. Same-employer stint tie must stay at employer level despite both stints matching exact claim.
        {
          id: "proof_stint_tie_context",
          title: "Twin Stints LLC",
          claim: "Cut billing query latency by 45% across warehouses.",
          heroMetric: "45%",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
      expect(resolved[index]?.provenance).toMatchObject({
        attribution: "unattributed",
        source: "none",
        experienceId: null,
        projects: [],
      });
    }
    expect(resolved[12]?.provenance).toMatchObject({
      attribution: "employer",
      source: "inferred",
      experienceId: null,
      employerName: "Twin Stints LLC",
      roleTitle: null,
      label: "Twin Stints LLC",
    });
  });

  it("preserves inequality, inline comparison, and hyphenated currency operators, blocks shared 2-token claims, and grounds project summary+outcome proofs", () => {
    expect([...extractMetricTokens("Kept checkout errors ≠5%.")]).toEqual([
      "≠5%",
    ]);
    expect([...extractMetricTokens("Kept checkout errors != 5%.")]).toEqual([
      "≠5%",
    ]);
    expect([...extractMetricTokens("Kept checkout errors =5%.")]).toEqual([
      "=5%",
    ]);
    expect([
      ...extractMetricTokens("Kept API p95<300ms under peak load."),
    ]).toEqual(["<300ms"]);
    expect([...extractMetricTokens("Checkout margin USD-2M.")]).toEqual([
      "-usd2m",
    ]);
    expect([...extractMetricTokens("Checkout margin USD 2M.")]).toEqual([
      "usd2m",
    ]);
    expect([
      ...extractMetricTokens("Sub-30ms response time across 2021-2023."),
    ]).toEqual(["30ms", "2021", "2023"]);

    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_ops",
          companyName: "Cedar Ops",
          title: "SRE",
          summary: "Checkout margin USD 2M.",
          achievements: [
            "Kept checkout errors =5%.",
            "Kept API p95<300ms under peak load.",
            "Reduced batch query time to 300ms.",
          ],
        },
        {
          id: "exp_north",
          companyName: "Northwind",
          title: "Engineer",
          achievements: ["Automated reconciliation."],
        },
        {
          id: "exp_south",
          companyName: "Southwind",
          title: "Analyst",
          achievements: ["Automated reconciliation."],
        },
        {
          id: "exp_east",
          companyName: "Eastwind",
          title: "Architect",
          achievements: ["Standardized telemetry."],
        },
        {
          id: "exp_west",
          companyName: "Westwind",
          title: "Developer",
          achievements: ["Standardized telemetry across billing pipelines."],
        },
      ],
      projects: [
        {
          id: "proj_ledger",
          name: "Ledger Engine",
          role: "Creator",
          summary: "Built distributed double-entry reconciliation engine.",
          outcome: "Cut nightly settlement runtime by 45%.",
        },
      ],
      proofBank: [
        // 1. ≠5% must never match =5% (foldLatinDiacritics must not strip U+0338 from ≠).
        {
          id: "proof_neq_vs_eq",
          title: "SRE",
          claim: "Kept checkout errors ≠5%.",
          heroMetric: "≠5%",
        },
        // 2. != 5% must also never match =5%.
        {
          id: "proof_ascii_neq_vs_eq",
          title: "SRE",
          claim: "Kept checkout errors != 5%.",
          heroMetric: "!= 5%",
        },
        // 3. p95<300ms must never ground a bare 300ms heroMetric.
        {
          id: "proof_p95_bare_metric",
          title: "SRE",
          claim: "Kept API p95<300ms under peak load.",
          heroMetric: "300ms",
        },
        // 4. Bare 300ms saved achievement must never ground a <300ms heroMetric.
        {
          id: "proof_bare_to_lt_metric",
          title: "SRE",
          claim: "Reduced batch query time to 300ms.",
          heroMetric: "<300ms",
        },
        // 5. USD-2M supportingContext must never match USD 2M summary.
        {
          id: "proof_usd_hyphen_context",
          title: "SRE",
          claim: "Reduced batch query time to 300ms.",
          heroMetric: "300ms",
          supportingContext: "Checkout margin USD-2M.",
        },
        // 6. Short 2-token claim shared verbatim by two employers must stay unattributed even if title matches one employer's role.
        {
          id: "proof_shared_two_token_exact",
          title: "Engineer",
          claim: "Automated reconciliation.",
        },
        // 7. Short 2-token claim whose tokens are fully contained in a competing employer's achievement must stay unattributed.
        {
          id: "proof_shared_two_token_subset",
          title: "Architect",
          claim: "Standardized telemetry.",
        },
        // 8. Fully grounded project proof (title=name, claim=outcome, supportingContext=summary) must infer project provenance cleanly.
        {
          id: "proof_grounded_project_summary_outcome",
          title: "Ledger Engine",
          claim: "Cut nightly settlement runtime by 45%.",
          heroMetric: "45%",
          supportingContext:
            "Built distributed double-entry reconciliation engine.",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    for (const index of [0, 1, 2, 3, 4, 5, 6]) {
      expect(resolved[index]?.provenance).toMatchObject({
        attribution: "unattributed",
        source: "none",
        experienceId: null,
        projects: [],
      });
    }
    expect(resolved[7]?.provenance).toMatchObject({
      attribution: "project",
      source: "inferred",
      explicit: false,
      experienceId: null,
      employerName: null,
      projects: [
        {
          id: "proj_ledger",
          name: "Ledger Engine",
          role: "Creator",
        },
      ],
      label: "Project: Ledger Engine",
    });
  });

  it("stays at employer scope when two stints at the same employer have overlapping claims", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_harbor_v1",
          companyName: "Harbor Data L.L.C",
          title: "Backend Engineer",
          startDate: "2020-01",
          endDate: "2021-12",
          achievements: [
            "Reduced billing query latency by 55% across reporting services.",
          ],
        },
        {
          id: "exp_harbor_v2",
          companyName: "Harbor Data L.L.C",
          title: "Senior Backend Engineer",
          startDate: "2022-01",
          isCurrent: true,
          achievements: [
            "Reduced billing query latency by 55% across reporting services and partner exports.",
          ],
        },
      ],
      projects: [],
      proofBank: [
        {
          id: "proof_unlinked_same_employer_overlap",
          title: "Backend Engineer",
          claim:
            "Reduced billing query latency by 55% across reporting services.",
          heroMetric: "55%",
        },
        {
          id: "proof_employer_only_same_employer_overlap",
          title: "Backend Engineer",
          claim:
            "Reduced billing query latency by 55% across reporting services.",
          heroMetric: "55%",
          employerName: "Harbor Data L.L.C",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    expect(resolved[0]?.provenance).toMatchObject({
      attribution: "employer",
      source: "inferred",
      experienceId: null,
      employerName: "Harbor Data L.L.C",
      roleTitle: null,
    });
    expect(resolved[1]?.provenance).toMatchObject({
      attribution: "employer",
      source: "saved",
      experienceId: null,
      employerName: "Harbor Data L.L.C",
      roleTitle: null,
    });
  });

  it("matches paraphrased, reordered, spelled-out-number, approximate, half-magnitude, and split-story proofs while disambiguating multi-stint roles", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_linden_lead",
          companyName: "Linden Freight",
          title: "Principal Platform Engineer",
          startDate: "2023-06",
          isCurrent: true,
          summary:
            "Owns dispatch routing APIs, warehouse telemetry screens, and internal release tooling.",
          achievements: [
            "Warehouse scanner screen from 18 seconds to 3 seconds (83%).",
            "It previously fetched the entire inventory ledger and filtered in the browser.",
            "Rewrote it to query indexed SKU partitions, paginate rows, and cache lookup tables.",
            "About 35% less effort per carrier webhook integration, with four freight carriers onboarded.",
            "Carriers used to hook straight into core dispatch handlers.",
            "Rebuilt this as one internal shipment contract with a thin adapter per carrier.",
            "Roughly halved turnaround time on custom manifest PDFs with a template-to-HTML compiler and visual regression diffing.",
            "Dispatch alerts delivered in under a second at 220+ shipments an hour.",
            "Replaced polling dashboard panels with a persistent socket stream per depot so bursts never stall updates.",
          ],
        },
        {
          id: "exp_linden_manager",
          companyName: "Linden Freight",
          title: "Quality Operations Lead",
          startDate: "2021-04",
          endDate: "2023-05",
          summary:
            "Led release QA operations and customer support escalations.",
          achievements: [
            "Grew the release QA group from three to seven and selected its automation framework and triage workflow.",
            "Escaped billing defects down around 35%. Added a release-readiness checklist and mandatory regression sign-off for high-volume routes.",
            "Merchant satisfaction lifted into the 90s. Embedded account history inside support tickets, cutting back-and-forth per escalation, and routed recurring bugs into sprint planning.",
          ],
        },
        {
          id: "exp_kestrel_advisor",
          companyName: "Kestrel Health",
          title: "Reliability Consultant",
          startDate: "2022-02",
          isCurrent: true,
          summary:
            "Advised on clinical scheduling resilience, cloud spend, and onboarding.",
          achievements: [
            "Critical triage services restored within three hours of an outage, 99.8% uptime. Authored failure runbooks and automated rollbacks for every release.",
            "Onboarding for five new hires from six weeks to twelve days. Replaced ad-hoc shadowing with written environment playbooks and structured pairing.",
            "Owned first half of the 2024 compliance audit documentation.",
          ],
        },
        {
          id: "exp_cobalt_migration",
          companyName: "Cobalt Retail",
          title: "Systems Developer",
          startDate: "2019-03",
          endDate: "2021-03",
          summary:
            "Migrated legacy point-of-sale billing modules from monolith Java 8 to modular services.",
          achievements: [
            "Cleared 90+ static analysis alerts from nightly builds. Replaced 14 obsolete dependencies first so the migration compiled cleanly.",
            "Cutover blockers cleared three weeks ahead of schedule. Partitioned compatibility patches across six engineers by module so nobody stalled another track.",
          ],
        },
      ],
      projects: [],
      proofBank: [
        // 1. Multi-sentence split story with abbreviated heroMetric and paraphrased context.
        {
          id: "proof_paraphrased_split_screen",
          title:
            "Cut warehouse scanner screen load from 18 seconds to 3 seconds",
          claim:
            "Rewrote the warehouse scanner screen to query indexed SKU partitions, paginate rows, and cache lookup tables, reducing load from 18 seconds to 3 seconds (83%).",
          heroMetric: "18s → 3s (83%)",
          supportingContext:
            "Previously fetched the full inventory ledger and filtered in the browser.",
        },
        // 2. Multi-stint disambiguation at Linden Freight: same ~35% figure, distinct domain (carrier integrations).
        {
          id: "proof_stint_disambig_carriers",
          title: "Cut carrier webhook integration effort by about 35%",
          claim:
            "Rebuilt carrier integrations as one internal shipment contract with a thin adapter per carrier, reducing effort by about 35% while onboarding four freight carriers.",
          heroMetric: "~35% less effort; 4 carriers",
          supportingContext:
            "Carriers previously hooked straight into core dispatch handlers.",
        },
        // 3. Multi-stint disambiguation at Linden Freight: same ~35% figure, distinct domain (escaped billing defects).
        {
          id: "proof_stint_disambig_defects",
          title: "Reduced escaped billing defects by ~35%",
          claim:
            "Added a release-readiness checklist and mandatory regression sign-off for high-volume routes, reducing escaped billing defects by around 35%.",
          heroMetric: "~35% fewer billing defects",
          supportingContext: "Release QA leadership at Linden Freight.",
        },
        // 4. Exact claim with descriptive title, spelled-out-to-digit heroMetric, and metric-free thematic gloss.
        {
          id: "proof_spelled_team_growth",
          title: "Grew release QA group from three to seven",
          claim:
            "Grew the release QA group from three to seven and selected its automation framework and triage workflow.",
          heroMetric: "3 → 7 QA engineers",
          supportingContext: "QA leadership and people management.",
        },
        // 5. Participial opposite-polarity subordinate clause in saved achievement ("cutting back-and-forth") must not falsely conflict with main UP outcome ("lifted into the 90s").
        {
          id: "proof_participial_polarity_safe",
          title: "Lifted merchant satisfaction into the 90s",
          claim:
            "Embedded account history inside support tickets and routed recurring bugs into sprint planning, lifting merchant satisfaction into the 90s.",
          heroMetric: "90s merchant satisfaction",
          supportingContext: "Customer support operations.",
        },
        // 6. Lexical "halved" -> "~50%" heroMetric equivalence.
        {
          id: "proof_halved_to_50_percent",
          title: "Halved custom manifest PDF turnaround time",
          claim:
            "Built a template-to-HTML compiler with visual regression diffing, roughly halving turnaround time on custom manifest PDFs.",
          heroMetric: "~50% faster manifest turnaround",
          supportingContext: "Internal release tooling.",
        },
        // 7. "under a second" <-> "under 1 second" and omitted trailing subordinate negation ("never stall").
        {
          id: "proof_subsecond_and_omitted_negation",
          title: "Sub-second dispatch alerts at 220+ shipments/hour",
          claim:
            "Dispatch alerts render in under a second while handling 220+ shipments an hour.",
          heroMetric: "under 1 second; 220+ shipments/hour",
          supportingContext:
            "Replaced polling dashboard panels with a persistent socket stream per depot.",
        },
        // 8. Hyphenated duration unit ("3-hour") matching spelled-out ("three hours").
        {
          id: "proof_hyphenated_vs_spelled_duration",
          title:
            "Restored critical triage services within three hours at 99.8% uptime",
          claim:
            "Authored failure runbooks and automated rollbacks for every release, enabling critical triage services to be restored within three hours of an outage at 99.8% uptime.",
          heroMetric: "3-hour restoration; 99.8% uptime",
        },
        // 9. Spelled-out multi-number claim matching digit heroMetric.
        {
          id: "proof_spelled_onboarding",
          title: "Cut new-hire onboarding from six weeks to twelve days",
          claim:
            "Replaced ad-hoc shadowing with written environment playbooks and structured pairing, cutting onboarding for five new hires from six weeks to twelve days.",
          heroMetric: "6 weeks → 12 days",
        },
        // 10. Reordered clauses with summary-paraphrased supportingContext and preserved "nobody stalled" negation.
        {
          id: "proof_reordered_with_summary_context",
          title: "Cleared cutover blockers three weeks ahead of schedule",
          claim:
            "Partitioned compatibility patches across six engineers by module so nobody stalled another track, clearing cutover blockers three weeks ahead of schedule.",
          heroMetric: "3 weeks early",
          supportingContext:
            "Legacy Java 8 monolith migration to modular services.",
        },
        // 11. Calendar "first half" MUST NOT ground a fabricated 50% reduction metric.
        {
          id: "proof_calendar_half_rejected",
          title: "Compliance audit documentation",
          claim:
            "Owned first half of the 2024 compliance audit documentation, cutting review time by 50%.",
          heroMetric: "50%",
        },
        // 12. Foreign employer named in supportingContext without appearing in the matched experience MUST fail closed.
        {
          id: "proof_foreign_employer_context_rejected",
          title: "Cleared 90+ static analysis alerts from nightly builds",
          claim:
            "Replaced 14 obsolete dependencies first so the migration compiled cleanly, clearing 90+ static analysis alerts from nightly builds.",
          heroMetric: "90+ alerts cleared",
          supportingContext:
            "Delivered during consulting work at Kestrel Health.",
        },
        // 13. Mismatched spelled-out count ("eight" vs "seven") MUST fail closed.
        {
          id: "proof_spelled_number_mismatch_rejected",
          title: "Grew release QA group from three to eight",
          claim:
            "Grew the release QA group from three to eight and selected its automation framework and triage workflow.",
          heroMetric: "3 → 8 QA engineers",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    const byId = new Map(
      resolved.map((item) => [item.entry.id, item.provenance]),
    );

    expect(byId.get("proof_paraphrased_split_screen")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_linden_lead",
      employerName: "Linden Freight",
      roleTitle: "Principal Platform Engineer",
    });
    expect(byId.get("proof_stint_disambig_carriers")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_linden_lead",
      employerName: "Linden Freight",
      roleTitle: "Principal Platform Engineer",
    });
    expect(byId.get("proof_stint_disambig_defects")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_linden_manager",
      employerName: "Linden Freight",
      roleTitle: "Quality Operations Lead",
    });
    expect(byId.get("proof_spelled_team_growth")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_linden_manager",
      employerName: "Linden Freight",
      roleTitle: "Quality Operations Lead",
    });
    expect(byId.get("proof_participial_polarity_safe")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_linden_manager",
      employerName: "Linden Freight",
      roleTitle: "Quality Operations Lead",
    });
    expect(byId.get("proof_halved_to_50_percent")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_linden_lead",
      employerName: "Linden Freight",
      roleTitle: "Principal Platform Engineer",
    });
    expect(byId.get("proof_subsecond_and_omitted_negation")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_linden_lead",
      employerName: "Linden Freight",
      roleTitle: "Principal Platform Engineer",
    });
    expect(byId.get("proof_hyphenated_vs_spelled_duration")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_kestrel_advisor",
      employerName: "Kestrel Health",
      roleTitle: "Reliability Consultant",
    });
    expect(byId.get("proof_spelled_onboarding")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_kestrel_advisor",
      employerName: "Kestrel Health",
      roleTitle: "Reliability Consultant",
    });
    expect(byId.get("proof_reordered_with_summary_context")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_cobalt_migration",
      employerName: "Cobalt Retail",
      roleTitle: "Systems Developer",
    });

    // Adversarial rejections stay strictly unattributed.
    for (const id of [
      "proof_calendar_half_rejected",
      "proof_foreign_employer_context_rejected",
      "proof_spelled_number_mismatch_rejected",
    ]) {
      expect(byId.get(id), `${id} should stay unattributed`).toMatchObject({
        attribution: "unattributed",
        source: "none",
        experienceId: null,
        employerName: null,
      });
    }
  });

  it("keeps genuinely ambiguous paraphrased claims unattributed across competing employers and projects", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_bramble",
          companyName: "Bramble Logistics",
          title: "Backend Engineer",
          achievements: [
            "Warehouse intake queues down 40% in latency.",
            "Replaced polling workers with event-driven stream consumers across regional hubs.",
          ],
        },
        {
          id: "exp_solstice",
          companyName: "Solstice Logistics",
          title: "Platform Engineer",
          achievements: [
            "Warehouse intake queues down 40% in latency.",
            "Replaced polling workers with event-driven stream consumers across core hubs.",
          ],
        },
        {
          id: "exp_metric_steal_guard",
          companyName: "Granite Cloud",
          title: "Staff Engineer",
          achievements: [
            "Cut checkout latency by 30% across payment endpoints.",
            "Reduced warehouse sync spend by $2M annually.",
          ],
        },
      ],
      projects: [
        {
          id: "proj_queue_kit",
          name: "QueueKit",
          summary: "Built event-driven telemetry batching toolkit.",
          outcome: "Cut nightly batch serialization time by 42%.",
        },
      ],
      proofBank: [
        // 1. Paraphrased multi-sentence claim matching two competing employers -> MUST stay unattributed.
        {
          id: "proof_paraphrased_competing_employers",
          title: "Cut warehouse intake queue latency by 40%",
          claim:
            "Replaced polling workers with event-driven stream consumers across hubs, reducing warehouse intake queue latency by 40%.",
          heroMetric: "40% lower latency",
        },
        // 2. SupportingContext attempting to steal $2M from an unrelated achievement -> MUST stay unattributed.
        {
          id: "proof_context_metric_steal",
          title: "Checkout latency win",
          claim: "Cut checkout latency by 30% across payment endpoints.",
          heroMetric: "30%",
          supportingContext: "Also cut checkout spend by $2M annually.",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    for (const item of resolved) {
      expect(item.provenance).toMatchObject({
        attribution: "unattributed",
        source: "none",
        experienceId: null,
        employerName: null,
      });
    }
  });

  it("blocks swapped clause metrics, reversed transitions, unsupported auxiliary metric subjects, incidental foreign employers, prose bound flips, curly-apostrophe negations, and mixed-polarity reversals while preserving Japanese numeric heroMetrics and short spelled-out percents", () => {
    const profile = CandidateProfileSchema.parse({
      ...createMultiEmployerProfile(),
      experiences: [
        {
          id: "exp_acme",
          companyName: "Acme Commerce",
          title: "Staff Engineer",
          achievements: [
            "Reduced checkout latency by 30% by caching repeat queries.",
            "Reduced payment failures by 20% by implementing retries.",
            "Warehouse scanner screen from 18 seconds to 3 seconds (83%).",
            "Compared hardware quotes from Beta Labs.",
            "Kept checkout latency over 200ms during the holiday traffic surge.",
            "Reduced search latency by 10% after caching repeat queries.",
            "Didn’t reduce checkout latency by 30% after migrating traffic to Redis.",
            "Increased payment approval rate by 10% by reducing retry delays.",
            "Cut latency by thirty percent.",
          ],
        },
        {
          id: "exp_beta",
          companyName: "Beta Labs",
          title: "Backend Engineer",
          achievements: ["Maintained vendor quote sheets."],
        },
        {
          id: "exp_ibm",
          companyName: "IBM",
          title: "Systems Engineer",
          achievements: ["Maintained mainframe batch schedulers."],
        },
        {
          id: "exp_jp_zero_downtime",
          companyName: "株式会社サンライズ",
          title: "リードエンジニア",
          achievements: [
            "ダウンタイムを発生させないまま処理時間を30%短縮しました",
          ],
        },
      ],
      projects: [],
      proofBank: [
        // 1. Swapping 30% and 20% across adjacent achievements MUST fail closed.
        {
          id: "proof_swapped_clause_metrics",
          title: "Checkout latency and payment reliability",
          claim:
            "Reduced checkout latency by 20% by caching repeat queries and reduced payment failures by 30% by implementing retries.",
          heroMetric: "20% / 30%",
        },
        // 2. Reversed range direction (3s -> 18s vs saved 18s -> 3s) MUST fail closed.
        {
          id: "proof_reversed_transition",
          title: "Warehouse scanner screen timing",
          claim: "Warehouse scanner screen from 3 seconds to 18 seconds (83%).",
          heroMetric: "3s → 18s (83%)",
        },
        // 3. Valid claim must NOT lend 30% to unsupported infrastructure-cost title.
        {
          id: "proof_unsupported_title_metric",
          title: "Reduced infrastructure costs by 30%",
          claim: "Reduced checkout latency by 30% by caching repeat queries.",
        },
        // 4. Valid claim must NOT lend 30% to unsupported infrastructure-cost heroMetric.
        {
          id: "proof_unsupported_hero_metric",
          title: "Checkout latency",
          claim: "Reduced checkout latency by 30% by caching repeat queries.",
          heroMetric: "Reduced infrastructure costs by 30%",
        },
        // 5. Valid claim must NOT lend 30% to unsupported infrastructure-cost supportingContext.
        {
          id: "proof_unsupported_context_metric",
          title: "Checkout latency",
          claim: "Reduced checkout latency by 30% by caching repeat queries.",
          supportingContext: "Reduced infrastructure costs by 30%.",
        },
        // 6. Incidental mention of Beta Labs in another Acme bullet must NOT authorize "Delivered at Beta Labs" on a checkout proof.
        {
          id: "proof_incidental_foreign_employer",
          title: "Checkout latency",
          claim: "Reduced checkout latency by 30% by caching repeat queries.",
          supportingContext: "Delivered at Beta Labs.",
        },
        // 7. Short 3-letter foreign employer ("IBM") in supportingContext MUST fail closed.
        {
          id: "proof_short_foreign_employer_ibm",
          title: "Checkout latency",
          claim: "Reduced checkout latency by 30% by caching repeat queries.",
          supportingContext: "Delivered at IBM.",
        },
        // 8. Prose bound flip ("under 200ms" vs saved "over 200ms") MUST fail closed.
        {
          id: "proof_prose_bound_flip",
          title: "Holiday latency",
          claim:
            "Kept checkout latency under 200ms during the holiday traffic surge.",
          heroMetric: "under 200ms",
        },
        // 9. Proof saying "Halved" (50%) must NOT match saved "10%".
        {
          id: "proof_halved_vs_10_percent",
          title: "Search latency",
          claim: "Halved search latency after caching repeat queries.",
        },
        // 10. Curly-apostrophe negation ("Didn’t reduce") MUST block affirmative claim.
        {
          id: "proof_curly_apostrophe_negation",
          title: "Redis migration",
          claim:
            "Reduced checkout latency by 30% after migrating traffic to Redis.",
          heroMetric: "30%",
        },
        // 11. Mixed-polarity saved clause ("Increased ... by reducing ...") MUST block reversed main polarity ("Decreased ... by reducing ...").
        {
          id: "proof_mixed_polarity_reversal",
          title: "Payment approval rate",
          claim:
            "Decreased payment approval rate by 10% by reducing retry delays.",
          heroMetric: "10%",
        },
        // 12. Exact Japanese proof with inline negation ("させないまま") and numeric heroMetric ("30%") MUST match cleanly.
        {
          id: "proof_jp_exact_with_numeric_hero",
          title: "処理時間30%短縮",
          claim: "ダウンタイムを発生させないまま処理時間を30%短縮しました",
          heroMetric: "30%",
        },
        // 13. Short claim equivalence ("Cut latency by thirty percent" <-> "Cut latency by 30%") MUST match cleanly.
        {
          id: "proof_short_spelled_percent",
          title: "Latency reduction",
          claim: "Cut latency by 30%.",
          heroMetric: "30%",
        },
      ],
    });

    const resolved = resolveProofBankProvenance(profile);
    const byId = new Map(
      resolved.map((item) => [item.entry.id, item.provenance]),
    );

    for (const id of [
      "proof_swapped_clause_metrics",
      "proof_reversed_transition",
      "proof_unsupported_title_metric",
      "proof_unsupported_hero_metric",
      "proof_unsupported_context_metric",
      "proof_incidental_foreign_employer",
      "proof_short_foreign_employer_ibm",
      "proof_prose_bound_flip",
      "proof_halved_vs_10_percent",
      "proof_curly_apostrophe_negation",
      "proof_mixed_polarity_reversal",
    ]) {
      expect(byId.get(id), `${id} should stay unattributed`).toMatchObject({
        attribution: "unattributed",
        source: "none",
        experienceId: null,
        employerName: null,
      });
    }

    expect(byId.get("proof_jp_exact_with_numeric_hero")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_jp_zero_downtime",
      employerName: "株式会社サンライズ",
      roleTitle: "リードエンジニア",
    });

    expect(byId.get("proof_short_spelled_percent")).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_acme",
      employerName: "Acme Commerce",
      roleTitle: "Staff Engineer",
    });
  });
});
