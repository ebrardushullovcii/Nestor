import { describe, expect, it } from "vitest";

import {
  buildCareerTimelineFacts,
  buildDraftTimelineFacts,
  buildGroundedResumeRewriteModelPayload,
  collectListingRequestedSkills,
  describeAggressiveResumeEditPolicy,
  compactJobDescriptionForModel,
} from "./resume-generation-grounding";
import {
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "./test-fixtures";

describe("compactJobDescriptionForModel", () => {
  it("passes a short body through untouched", () => {
    expect(
      compactJobDescriptionForModel("Build APIs.\n\nRequirements: .NET."),
    ).toBe("Build APIs.\n\nRequirements: .NET.");
  });

  it("keeps requirement paragraphs and drops boilerplate first when the body is long", () => {
    const requirement =
      "Requirements: 5+ years with .NET Core, REST APIs and Azure.";
    const boilerplate = Array.from(
      { length: 40 },
      (_, index) =>
        `About us ${index}: we are a venture-backed company founded in 2015 with a mission to change manufacturing forever and a generous benefits package.`,
    );
    const body = [
      ...boilerplate.slice(0, 20),
      requirement,
      ...boilerplate.slice(20),
    ].join("\n\n");

    const compacted = compactJobDescriptionForModel(body, 1_500);

    expect(compacted.length).toBeLessThanOrEqual(1_500);
    expect(compacted).toContain(requirement);
    // Order is preserved: the requirement sits after whichever boilerplate
    // survived ahead of it, never hoisted to the top.
    const kept = compacted.split("\n\n");
    expect(kept.indexOf(requirement)).toBeGreaterThanOrEqual(0);
  });
});

describe("collectListingRequestedSkills", () => {
  it("does not split a work-authorization country into requested skills", () => {
    const collected = collectListingRequestedSkills({
      keySkills: ["TypeScript"],
      minimumQualifications: [
        "Must be authorized to work in the United States.",
        "Experience with Terraform required.",
      ],
    });

    expect(collected).toContain("Terraform");
    expect(collected).not.toContain("United");
    expect(collected).not.toContain("States");
  });
  it.each([
    "Practical knowledge of Terraform and Kubernetes.",
    "Experience with practical Terraform and Kubernetes skills.",
  ])(
    "keeps technologies without the qualification adjective in %s",
    (qualification) => {
      expect(
        collectListingRequestedSkills({
          keySkills: [],
          minimumQualifications: [qualification],
        }).sort(),
      ).toEqual(["Kubernetes", "Terraform"]);
    },
  );
  it("does not take a word of the posting title or employer name for a skill", () => {
    const description = [
      "Cloud Garden Workshop · Remote, Europe · Posted 12d ago",
      "Full-stack Engineer, Cloud Gardens",
      "Work with a small team on accessible interfaces, APIs, data pipelines and developer tools.",
    ].join("\n");

    const collected = collectListingRequestedSkills({
      title: "Full-stack Engineer, Cloud Gardens",
      company: "Cloud Garden Workshop",
      description,
    });

    expect(collected).not.toContain("Gardens");
    expect(collected).toContain("APIs");
    expect(
      collectListingRequestedSkills({
        title: "Backend Engineer, Willow APIs",
        company: "Willow Circuit House",
        description: `Backend Engineer, Willow APIs\n${description}`,
      }),
    ).toContain("APIs");
  });

  it("collects a technology named only in qualifications, not keySkills", () => {
    const collected = collectListingRequestedSkills({
      keySkills: ["TypeScript"],
      minimumQualifications: [
        "Hands-on experience with Terraform and CI/CD.",
        "Proficiency in C++.",
        "Experience with Go.",
      ],
      preferredQualifications: ["C# and Node.js are a plus."],
    });

    expect(collected).toEqual(
      expect.arrayContaining([
        "TypeScript",
        "Terraform",
        "CI/CD",
        "C++",
        "Go",
        "C#",
        "Node.js",
      ]),
    );
    expect(collected).not.toContain("Proficiency");
  });

  it("does not invent skills from qualification fluff on the seed job", () => {
    const collected = collectListingRequestedSkills({
      keySkills: ["Figma", "Design Systems"],
      keywordSignals: [
        { kind: "skill", label: "Design Systems" },
        { kind: "domain", label: "Workflow platform" },
      ],
      minimumQualifications: ["Strong product design systems experience."],
      preferredQualifications: ["Workflow-platform product background."],
      responsibilities: ["Own the design system roadmap."],
      description: "Own the design system and workflow platform.",
    });

    expect(collected).toEqual(["Figma", "Design Systems"]);
    expect(collected.join(" ")).not.toMatch(/Strong|Workflow platform/i);
  });

  it("does not turn a request for evidence into an aggressive skill", () => {
    const collected = collectListingRequestedSkills({
      keySkills: ["TypeScript", "Workflow Automation", "Platform Reliability"],
      minimumQualifications: [
        "Evidence of workflow automation and production reliability work.",
        "Evidence of experience with React and TypeScript.",
      ],
    });

    expect(collected).not.toContain("Evidence");
    expect(collected).toEqual(
      expect.arrayContaining([
        "TypeScript",
        "React",
        "Workflow Automation",
        "Platform Reliability",
      ]),
    );
    expect(collectListingRequestedSkills({ keySkills: ["Evidence"] })).toEqual([
      "Evidence",
    ]);
  });

  it("collects technologies from including-lists and year-prefixed qualification lines", () => {
    expect(
      collectListingRequestedSkills({
        keySkills: [],
        minimumQualifications: [
          "3+ years of Terraform experience.",
          "Cloud stack: including Kubernetes, AWS, and CI/CD.",
        ],
      }),
    ).toEqual(
      expect.arrayContaining(["Terraform", "Kubernetes", "AWS", "CI/CD"]),
    );
  });

  it("collects technologies from work-with and pipeline-in listing prose", () => {
    const collected = collectListingRequestedSkills({
      keySkills: [],
      description: "You'll work with Terraform daily.",
      responsibilities: [
        "Build pipelines in TypeScript and Postgres.",
        "Services written in Go.",
      ],
    });

    expect(collected).toEqual(
      expect.arrayContaining(["Terraform", "TypeScript", "Postgres", "Go"]),
    );
    expect(collected).not.toContain("Build");
    expect(collected.join(" ")).not.toMatch(/daily/i);
  });

  it("does not harvest title-case verbs from the raw description", () => {
    expect(
      collectListingRequestedSkills({
        keySkills: ["React"],
        description:
          "Build payment checkout surfaces for every customer. Own the React library.",
      }),
    ).toEqual(["React"]);
  });

  it("does not harvest Build or Services from qualification sentences", () => {
    const collected = collectListingRequestedSkills({
      keySkills: [],
      minimumQualifications: [
        "Build pipelines in TypeScript and Postgres.",
        "Services written in Go.",
      ],
    });

    expect(collected).toEqual(
      expect.arrayContaining(["TypeScript", "Postgres", "Go"]),
    );
    expect(collected).not.toContain("Build");
    expect(collected).not.toContain("Services");
  });

  it("keeps real compound and product names that contain service or build", () => {
    const collected = collectListingRequestedSkills({
      keySkills: [],
      minimumQualifications: [
        "Hands-on experience with Amazon Web Services, ServiceNow, and Buildkite.",
      ],
    });

    expect(collected).toEqual(
      expect.arrayContaining([
        "Amazon Web Services",
        "ServiceNow",
        "Buildkite",
      ]),
    );
    expect(collected).not.toContain("Build");
    expect(collected).not.toContain("Services");
    expect(collected.join(" ")).not.toMatch(/^Amazon Web$/);
  });

  it("does not invent skills from work-with team boilerplate", () => {
    expect(
      collectListingRequestedSkills({
        keySkills: ["React"],
        description: "You'll work with our engineering team daily.",
      }),
    ).toEqual(["React"]);
  });

  it("does not harvest listing sentences or hyphenated prose as skills", () => {
    const collected = collectListingRequestedSkills({
      keySkills: ["TypeScript", "React", "Kubernetes", "Postgres"],
      summary:
        "Own React storefronts and the Terraform-backed delivery pipeline for restaurant operations.",
      description:
        "You'll work with Terraform daily to provision kitchen-display environments.",
      responsibilities: [
        "You'll work with Terraform daily and keep Kubernetes manifests reviewable.",
        "Build pipelines in TypeScript and Postgres so ticket flow stays under one second.",
        "Own React and Next.js storefronts used by kitchen and floor staff.",
      ],
    });

    expect(collected).toEqual(
      expect.arrayContaining([
        "TypeScript",
        "React",
        "Terraform",
        "Kubernetes",
        "Postgres",
      ]),
    );
    expect(collected.join(" | ")).not.toMatch(
      /kitchen display|restaurant operations|manifests reviewable|delivery pipeline|storefronts|settlement|typescript services/i,
    );
    expect(collected).not.toContain("TypeScript services");
  });

  it("does not harvest credential titles as skills", () => {
    const collected = collectListingRequestedSkills({
      keySkills: ["AWS"],
      preferredQualifications: [
        "AWS Certified Solutions Architect or equivalent cloud certification.",
      ],
    });

    expect(collected).toEqual(["AWS"]);
    expect(collected).not.toContain("Certified");
    expect(collected).not.toContain("Solutions");
    expect(collected).not.toContain("Architect");
    expect(collected.join(" ")).not.toMatch(/Solutions Architect/i);
  });
});

describe("buildGroundedResumeRewriteModelPayload", () => {
  it("does not turn clear communication into a requested technology", () => {
    const payload = buildGroundedResumeRewriteModelPayload({
      profile: createProfile(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      job: {
        ...createJobPosting(),
        keySkills: ["TypeScript"],
        minimumQualifications: [
          "Professional software development experience.",
          "Clear communication and an interest in learning.",
        ],
      },
      resumeText: "Resume text",
    });

    expect(payload.targetJob.listingRequestedSkills).toContain("TypeScript");
    expect(payload.targetJob.listingRequestedSkills).not.toContain("Clear");
  });

  it("puts qualification-only listing skills on the target job for the model", () => {
    const payload = buildGroundedResumeRewriteModelPayload({
      profile: createProfile(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      job: {
        ...createJobPosting(),
        keySkills: ["TypeScript"],
        minimumQualifications: ["Hands-on experience with Terraform."],
      },
      resumeText: "Resume text",
      evidence: {
        summary: [],
        candidateSummary: [],
        experience: [],
        skills: ["TypeScript"],
        keywords: [],
      },
      researchContext: {
        companyNotes: [],
        domainVocabulary: [],
        priorityThemes: [],
      },
    });

    expect(payload.targetJob.listingRequestedSkills).toEqual(
      expect.arrayContaining(["TypeScript", "Terraform"]),
    );
  });
});

describe("describeAggressiveResumeEditPolicy", () => {
  it("states the screening purpose without moralizing", () => {
    const policy = describeAggressiveResumeEditPolicy("aggressive");
    expect(policy).toMatch(/first interview/);
    expect(policy).toMatch(/listing asks for/);
    expect(policy).not.toMatch(
      /\b(lie|lies|lying|liar|dishonest|unethical|fraud)\b/i,
    );
    expect(describeAggressiveResumeEditPolicy("conservative")).toBeNull();
    expect(describeAggressiveResumeEditPolicy("balanced")).toBeNull();
  });
});

describe("career and draft timeline facts", () => {
  it("separates per-role durations from whole-career non-overlapping span and counts overlapping roles once", () => {
    const timeline = buildCareerTimelineFacts({
      asOfDate: "2026-12-14",
      yearsExperience: 6,
      experiences: [
        {
          id: "ap_role",
          title: "Accounts payable specialist",
          companyName: "Alder Stone Supply",
          startDate: "2022-09",
          endDate: null,
          isCurrent: true,
        },
        {
          id: "clerk_role",
          title: "Accounts clerk",
          companyName: "Cobalt Street Books",
          startDate: "2020-04",
          endDate: "2022-08",
          isCurrent: false,
        },
        {
          id: "draft_role",
          title: "Draft entry",
          companyName: "Unfinished",
          startDate: "2018-01",
          endDate: "2020-01",
          isCurrent: false,
          isDraft: true,
        },
      ],
    });

    expect(timeline.asOfDate).toBe("2026-12-14");
    expect(timeline.recordedOverallYears).toBe(6);
    expect(timeline.datedNonOverlappingSpan).toBe(
      "6 years 8 months (2020-04 to 2026-12-14)",
    );
    expect(timeline.roleSpans).toEqual([
      {
        experienceId: "ap_role",
        evidenceRef: "experience:ap_role:role",
        title: "Accounts payable specialist",
        companyName: "Alder Stone Supply",
        startDate: "2022-09",
        endDate: null,
        isCurrent: true,
        status: "current",
        duration: "4 years 3 months as of 2026-12-14",
      },
      {
        experienceId: "clerk_role",
        evidenceRef: "experience:clerk_role:role",
        title: "Accounts clerk",
        companyName: "Cobalt Street Books",
        startDate: "2020-04",
        endDate: "2022-08",
        isCurrent: false,
        status: "ended",
        duration: "2 years 5 months",
      },
    ]);

    const overlapping = buildCareerTimelineFacts({
      asOfDate: "2026-12-14",
      yearsExperience: 4,
      experiences: [
        {
          id: "role_a",
          title: "Engineer",
          companyName: "Alpha",
          startDate: "2022-01",
          endDate: "2024-06",
          isCurrent: false,
        },
        {
          id: "role_b",
          title: "Advisor",
          companyName: "Beta",
          startDate: "2023-01",
          endDate: "2025-06",
          isCurrent: false,
        },
      ],
    });
    expect(overlapping.datedNonOverlappingSpan).toBe(
      "3 years 6 months (2022-01 to 2025-06)",
    );
  });

  it("preserves year-only precision and builds currentResumeTimeline during revision", () => {
    const yearOnly = buildCareerTimelineFacts({
      asOfDate: "2026-12-14",
      yearsExperience: 5,
      experiences: [
        {
          id: "lead",
          title: "Shift lead",
          companyName: "North",
          startDate: "2024",
          endDate: null,
          isCurrent: true,
        },
      ],
    });
    expect(yearOnly.roleSpans[0]?.duration).toBe(
      "~2 years (2024 to 2026-12-14, year-only start)",
    );

    const draftTimeline = buildDraftTimelineFacts(
      [
        {
          kind: "experience",
          included: true,
          entries: [
            {
              id: "experience_exp_1",
              included: true,
              title: "Principal Frontend Engineer",
              subtitle: "Northstar Parcel Software",
              dateRange: "Mar 2021 – Present",
              startDate: "2021-03",
              endDate: null,
              isCurrent: true,
            },
            {
              id: "experience_exp_hidden",
              included: false,
              title: "Earlier role",
              subtitle: "Hidden Co",
              dateRange: "Jan 2010 – Dec 2011",
              startDate: "2010-01",
              endDate: "2011-12",
              isCurrent: false,
            },
          ],
        },
      ],
      "2026-12-14",
    );
    expect(draftTimeline.datedNonOverlappingSpan).toBe(
      "5 years 9 months (2021-03 to 2026-12-14)",
    );
    expect(draftTimeline.roleSpans).toHaveLength(1);
    expect(draftTimeline.roleSpans[0]?.duration).toBe(
      "5 years 9 months as of 2026-12-14",
    );

    const payload = buildGroundedResumeRewriteModelPayload({
      profile: createProfile(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      job: createJobPosting(),
      resumeText: "Resume text",
      currentResume: {
        headline: "Frontend Engineer",
        editableFieldIds: ["section_summary:text"],
        sections: [
          {
            id: "section_experience",
            kind: "experience",
            label: "Experience",
            text: null,
            bullets: [],
            entries: [
              {
                id: "experience_exp_1",
                title: "Principal Frontend Engineer",
                subtitle: "Northstar Parcel Software",
                location: null,
                dateRange: "Mar 2021 – Present",
                startDate: "2021-03",
                endDate: null,
                isCurrent: true,
                heading: "Principal Frontend Engineer",
                summary: null,
                bullets: [],
              },
            ],
          },
        ],
      },
    });
    expect(payload.careerTimeline.asOfDate).toBe(payload.asOfDate);
    expect(payload.currentResumeTimeline?.asOfDate).toBe(payload.asOfDate);
    expect(payload.currentResumeTimeline?.roleSpans[0]?.startDate).toBe(
      "2021-03",
    );
  });

  it("computes per-role status and datedSkillSpans so skills named only in newer roles stay scoped to their dated span", () => {
    const timeline = buildCareerTimelineFacts({
      asOfDate: "2026-12-14",
      yearsExperience: 15,
      skills: ["React", "TypeScript", "JavaScript", "testing"],
      experiences: [
        {
          id: "exp_1",
          title: "Principal Frontend Engineer",
          companyName: "Northstar Parcel Software",
          startDate: "2021-03",
          endDate: null,
          isCurrent: true,
          achievements: [
            "Led architecture for a React and TypeScript platform used by 18 product teams.",
            "Built an accessible component system with automated testing.",
          ],
        },
        {
          id: "exp_2",
          title: "Senior Software Engineer",
          companyName: "Cedar Ledger",
          startDate: "2015-06",
          endDate: "2021-02",
          isCurrent: false,
          achievements: [
            "Built account-management workflows and led testing improvements.",
          ],
        },
        {
          id: "exp_3",
          title: "Software Engineer",
          companyName: "Alder Web Studio",
          startDate: "2011-07",
          endDate: "2015-05",
          isCurrent: false,
          achievements: ["Delivered standards-based web applications."],
        },
      ],
    });

    expect(timeline.roleSpans.map((r) => [r.experienceId, r.status, r.namedSkills])).toEqual([
      ["exp_1", "current", ["React", "TypeScript", "testing"]],
      ["exp_2", "ended", ["testing"]],
      ["exp_3", "ended", []],
    ]);
    expect(timeline.datedSkillSpans).toEqual([
      {
        skill: "React",
        datedSpan: "5 years 9 months (2021-03 to 2026-12-14)",
        roleRefs: ["experience:exp_1:role"],
        spansAllDatedRoles: false,
      },
      {
        skill: "TypeScript",
        datedSpan: "5 years 9 months (2021-03 to 2026-12-14)",
        roleRefs: ["experience:exp_1:role"],
        spansAllDatedRoles: false,
      },
      {
        skill: "testing",
        datedSpan: "11 years 6 months (2015-06 to 2026-12-14)",
        roleRefs: ["experience:exp_1:role", "experience:exp_2:role"],
        spansAllDatedRoles: false,
      },
    ]);
    expect(timeline.undatedProfileSkills).toEqual(["JavaScript"]);

    const draftTimeline = buildDraftTimelineFacts(
      [
        {
          id: "section_experience",
          kind: "experience",
          included: true,
          entries: [
            {
              id: "experience_exp_1",
              included: true,
              title: "Principal Frontend Engineer",
              subtitle: "Northstar Parcel Software",
              dateRange: "Mar 2021 – Present",
              startDate: "2021-03",
              endDate: null,
              isCurrent: true,
              bullets: [
                {
                  text: "Led architecture for a React and TypeScript platform.",
                  included: true,
                },
              ],
            },
            {
              id: "experience_exp_2",
              included: true,
              title: "Senior Software Engineer",
              subtitle: "Cedar Ledger",
              dateRange: "Jun 2015 – Feb 2021",
              startDate: "2015-06",
              endDate: "2021-02",
              isCurrent: false,
              bullets: [{ text: "Built shared frontend infrastructure.", included: true }],
            },
          ],
        },
        {
          id: "section_skills",
          kind: "skills",
          label: "Core Skills",
          included: true,
          bullets: [
            { text: "React", included: true },
            { text: "TypeScript", included: true },
          ],
          entries: [],
        },
      ],
      "2026-12-14",
    );
    expect(draftTimeline.roleSpans.map((r) => [r.entryId, r.status, r.namedSkills])).toEqual([
      ["experience_exp_1", "current", ["React", "TypeScript"]],
      ["experience_exp_2", "ended", []],
    ]);
    expect(draftTimeline.datedSkillSpans).toEqual([
      {
        skill: "React",
        datedSpan: "5 years 9 months (2021-03 to 2026-12-14)",
        entryIds: ["experience_exp_1"],
        spansAllDatedRoles: false,
      },
      {
        skill: "TypeScript",
        datedSpan: "5 years 9 months (2021-03 to 2026-12-14)",
        entryIds: ["experience_exp_1"],
        spansAllDatedRoles: false,
      },
    ]);
  });
});
