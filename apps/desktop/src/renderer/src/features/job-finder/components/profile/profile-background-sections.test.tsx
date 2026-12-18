// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useFieldArray, useForm } from "react-hook-form";
import { afterEach, describe, expect, it } from "vitest";
import {
  CandidateProfileSchema,
  CandidateProofBankEntrySchema,
} from "@nestor/contracts";
import {
  createProfileEditorValues,
  type ProfileEditorValues,
} from "../../lib/profile-editor";
import {
  formatDisplayUrl,
  formatLinkKindLabel,
  joinRecordSubtitle,
  ProfileBackgroundProofBankSection,
  ProfileBackgroundSupportingDetailSection,
  type ProofBankExperienceOption,
} from "./profile-background-sections";
import { ProfileSetupExtrasStep } from "./setup/profile-setup-step-sections-extra";

function createTestProfile(
  overrides?: Partial<ReturnType<typeof CandidateProfileSchema.parse>>,
) {
  return CandidateProfileSchema.parse({
    id: "synthetic-ui-profile",
    fullName: "Jordan Rivera",
    headline: "Senior Engineer",
    currentLocation: "Berlin, Germany",
    yearsExperience: 6,
    baseResume: {
      id: "resume_1",
      fileName: "jordan.pdf",
      uploadedAt: "2026-12-01T00:00:00.000Z",
    },
    experiences: [
      {
        id: "exp_harbor",
        companyName: "Harbor Data L.L.C",
        title: "Database Consultant",
        startDate: "2021-06",
        endDate: "2023-12",
        isDraft: false,
      },
      {
        id: "exp_northwind",
        companyName: "Northwind Commerce",
        title: "Senior Full-Stack Engineer",
        startDate: "2024-01",
        isCurrent: true,
        isDraft: false,
      },
    ],
    proofBank: [
      {
        id: "proof_sql",
        title: "Billing query speedup",
        claim: "Cut critical billing query latency by 55%.",
        heroMetric: "55%",
        experienceId: "exp_harbor",
        employerName: "Harbor Data L.L.C",
        roleTitle: "Database Consultant",
      },
    ],
    ...overrides,
  });
}

function BackgroundHarness(props: {
  profile: ReturnType<typeof CandidateProfileSchema.parse>;
  experienceOptions?: readonly ProofBankExperienceOption[];
}) {
  const profileForm = useForm<ProfileEditorValues>({
    defaultValues: createProfileEditorValues(props.profile),
  });
  const proofBankArray = useFieldArray({
    control: profileForm.control,
    keyName: "fieldKey",
    name: "proofBank",
  });
  return (
    <ProfileBackgroundProofBankSection
      backgroundArrays={{ proofBankArray } as never}
      {...(props.experienceOptions
        ? { experienceOptions: props.experienceOptions }
        : {})}
      isProfileSetupPending={false}
      profileForm={profileForm}
    />
  );
}

function SetupHarness(props: {
  profile: ReturnType<typeof CandidateProfileSchema.parse>;
}) {
  const profileForm = useForm<ProfileEditorValues>({
    defaultValues: createProfileEditorValues(props.profile),
  });
  const proofBankArray = useFieldArray({
    control: profileForm.control,
    keyName: "fieldKey",
    name: "proofBank",
  });
  return (
    <ProfileSetupExtrasStep
      backgroundArrays={{ proofBankArray } as never}
      isProfileSetupPending={false}
      profileForm={profileForm}
      renderFooter={() => null}
    />
  );
}

describe("proof-bank experience link picker in Profile Background and Setup", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;

  function render(node: ReactNode) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(node);
    });
    return container;
  }

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;
  });

  it("populates linked work experience choices independently when records.experiences is not loaded on Background", () => {
    const profileWithUnloadedExperiences = createTestProfile({
      experiences: [],
    });
    const host = render(
      <BackgroundHarness
        experienceOptions={[
          {
            value: "exp_harbor",
            label: "Harbor Data L.L.C — Database Consultant",
          },
          {
            value: "exp_northwind",
            label: "Northwind Commerce — Senior Full-Stack Engineer",
          },
        ]}
        profile={profileWithUnloadedExperiences}
      />,
    );

    const trigger = host.querySelector("#proof-record-proof_sql-experience-id");
    expect(trigger).not.toBeNull();
    expect(host.textContent).toContain(
      "Active attribution: Harbor Data L.L.C — Database Consultant",
    );
  });

  it("surfaces a deleted or draft linked experience id clearly so the user can unlink it", () => {
    const profileWithDeletedLink = createTestProfile({
      experiences: [],
      proofBank: [
        CandidateProofBankEntrySchema.parse({
          id: "proof_stale",
          title: "Legacy win",
          claim: "Cut latency by 40%.",
          experienceId: "exp_deleted_99",
        }),
      ],
    });
    const host = render(
      <BackgroundHarness
        experienceOptions={[
          {
            value: "exp_northwind",
            label: "Northwind Commerce — Senior Full-Stack Engineer",
          },
        ]}
        profile={profileWithDeletedLink}
      />,
    );

    expect(host.textContent).toContain(
      "Linked work experience (exp_deleted_99) is missing or still a draft",
    );
  });

  it("renders the linked work experience picker and active scope in Guided Setup", () => {
    const host = render(<SetupHarness profile={createTestProfile()} />);

    const card = host.querySelector("#proof-record-proof_sql");
    expect(card).not.toBeNull();
    // Expand the collapsible proof card in Setup to inspect its fields.
    const summary = card?.querySelector("summary");
    expect(summary).not.toBeNull();
    act(() => {
      summary!.click();
    });
    expect(
      host.querySelector("#proof-record-proof_sql-experience-id"),
    ).not.toBeNull();
    expect(host.textContent).toContain(
      "Active attribution: Harbor Data L.L.C — Database Consultant",
    );
  });

  it("displays linked project provenance instead of Unattributed in Profile Background and Setup", () => {
    const projectProfile = createTestProfile({
      projects: [
        {
          id: "proj_ledger",
          name: "LedgerBench",
          projectType: "Open source",
          summary: "SQLite WAL benchmark suite.",
          role: "Creator",
          skills: ["SQLite"],
          outcome: "Adopted by 1,200 developers.",
          projectUrl: null,
          repositoryUrl: null,
          caseStudyUrl: null,
        },
      ],
      proofBank: [
        CandidateProofBankEntrySchema.parse({
          id: "proof_proj",
          title: "Benchmark adoption",
          claim: "Adopted by 1,200 developers.",
          projectIds: ["proj_ledger"],
          roleTitle: "Creator",
        }),
      ],
    });

    const bgHost = render(
      <BackgroundHarness experienceOptions={[]} profile={projectProfile} />,
    );
    expect(bgHost.textContent).toContain(
      "Active attribution: Project: LedgerBench — Creator.",
    );
    expect(bgHost.textContent).not.toContain(
      "Active attribution: No explicit link saved",
    );

    act(() => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;

    const setupHost = render(<SetupHarness profile={projectProfile} />);
    const card = setupHost.querySelector("#proof-record-proof_proj");
    expect(card).not.toBeNull();
    const summary = card?.querySelector("summary");
    act(() => {
      summary!.click();
    });
    expect(setupHost.textContent).toContain(
      "Active attribution: Project: LedgerBench — Creator.",
    );
    expect(setupHost.textContent).not.toContain(
      "Active attribution: No explicit link saved",
    );
  });

  it("accurately describes blank proof attribution as conditional on unique achievement grounding", () => {
    const blankProfile = createTestProfile({
      proofBank: [
        CandidateProofBankEntrySchema.parse({
          id: "proof_blank",
          title: "Latency win",
          claim: "Cut query latency by 55%.",
        }),
      ],
    });

    const host = render(
      <BackgroundHarness experienceOptions={[]} profile={blankProfile} />,
    );
    expect(host.textContent).toContain(
      "Active attribution: No explicit link saved (matches a saved role or project only if uniquely grounded in its achievements; otherwise shown as unattributed).",
    );
    expect(host.textContent).not.toContain(
      "models will not assign this metric to an employer",
    );
  });

  it("disambiguates repeat stints with the same employer and role in Guided Setup proof pickers", () => {
    const repeatProfile = createTestProfile({
      experiences: [
        {
          id: "exp_harbor_early",
          companyName: "Harbor Data L.L.C",
          companyUrl: null,
          title: "Database Consultant",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2020-01",
          endDate: "2021-06",
          isCurrent: false,
          isDraft: false,
          summary: null,
          achievements: [],
          skills: [],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
        {
          id: "exp_harbor_return",
          companyName: "Harbor Data L.L.C",
          companyUrl: null,
          title: "Database Consultant",
          employmentType: "Full-time",
          location: "Remote",
          workMode: ["remote"],
          startDate: "2023-03",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: null,
          achievements: [],
          skills: [],
          domainTags: [],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ],
      proofBank: [
        CandidateProofBankEntrySchema.parse({
          id: "proof_repeat",
          title: "Return stint win",
          claim: "Cut query latency by 55%.",
          experienceId: "exp_harbor_return",
        }),
      ],
    });

    const host = render(<SetupHarness profile={repeatProfile} />);
    const card = host.querySelector("#proof-record-proof_repeat");
    const summary = card?.querySelector("summary");
    act(() => {
      summary!.click();
    });
    expect(host.textContent).toContain(
      "Harbor Data L.L.C — Database Consultant (2023-03 – Present)",
    );
  });
});

function SupportingDetailHarness(props: {
  profile: ReturnType<typeof CandidateProfileSchema.parse>;
}) {
  const profileForm = useForm<ProfileEditorValues>({
    defaultValues: createProfileEditorValues(props.profile),
  });
  const projectArray = useFieldArray({
    control: profileForm.control,
    keyName: "fieldKey",
    name: "projects",
  });
  const linkArray = useFieldArray({
    control: profileForm.control,
    keyName: "fieldKey",
    name: "links",
  });
  const languageArray = useFieldArray({
    control: profileForm.control,
    keyName: "fieldKey",
    name: "languages",
  });
  return (
    <ProfileBackgroundSupportingDetailSection
      backgroundArrays={{ projectArray, linkArray, languageArray } as never}
      isProfileSetupPending={false}
      profileForm={profileForm}
    />
  );
}

describe("record subtitles", () => {
  it("drops parts that repeat the title or each other", () => {
    expect(joinRecordSubtitle("Portfolio", ["Portfolio", "a.example"])).toBe(
      "a.example",
    );
    expect(
      joinRecordSubtitle("ClipVault", [
        "Personal project",
        null,
        "personal project",
        "clipvault.example",
      ]),
    ).toBe("Personal project · clipvault.example");
    expect(joinRecordSubtitle("English", [""])).toBe("");
  });

  it("names link types the way people write them", () => {
    expect(formatLinkKindLabel("linkedin")).toBe("LinkedIn");
    expect(formatLinkKindLabel("github")).toBe("GitHub");
    expect(formatLinkKindLabel("case_study")).toBe("Case study");
    expect(formatLinkKindLabel(null)).toBe("");
  });

  it("shows a URL without its scheme, www or trailing slash", () => {
    expect(formatDisplayUrl("https://www.portfolio.example/")).toBe(
      "portfolio.example",
    );
    expect(formatDisplayUrl("https://github.com/someone/app?tab=1")).toBe(
      "github.com/someone/app",
    );
    expect(formatDisplayUrl(null)).toBe("");
  });
});

describe("Projects, links and languages on Background", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;
  });

  function render(node: ReactNode) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(node);
    });
    return container;
  }

  const cardSubtitle = (host: HTMLElement, id: string) =>
    host
      .querySelector(`#${id} [data-slot="disclosure-summary"]`)
      ?.querySelector("span.grid > span:last-child")?.textContent;

  it("titles each group and keeps each card subtitle free of its title", () => {
    const host = render(
      <SupportingDetailHarness
        profile={createTestProfile({
          projects: [
            {
              id: "project_clip",
              name: "ClipVault",
              projectType: "Personal project",
              projectUrl: "https://clipvault.example/",
            } as never,
          ],
          links: [
            {
              id: "link_portfolio",
              label: "Portfolio",
              kind: "portfolio",
              url: "https://www.portfolio.example/",
            } as never,
            {
              id: "link_linkedin",
              label: "LinkedIn",
              kind: "linkedin",
              url: "https://linkedin.com/in/someone",
            } as never,
          ],
          spokenLanguages: [
            {
              id: "language_en",
              language: "English",
              proficiency: "C2, proficient",
            } as never,
          ],
        })}
      />,
    );

    const headings = [...host.querySelectorAll("h3")].map((heading) =>
      heading.textContent?.replace(/\d+$/, ""),
    );
    expect(headings).toEqual(["Projects", "Links", "Languages"]);
    for (const id of [
      "profile-background-projects-heading",
      "profile-background-links-heading",
      "profile-background-languages-heading",
    ]) {
      expect(
        host.querySelector(`section[aria-labelledby="${id}"]`),
      ).not.toBeNull();
    }

    expect(cardSubtitle(host, "project-record-project_clip")).toBe(
      "Personal project · clipvault.example",
    );
    expect(cardSubtitle(host, "link-record-link_portfolio")).toBe(
      "portfolio.example",
    );
    expect(cardSubtitle(host, "link-record-link_linkedin")).toBe(
      "linkedin.com/in/someone",
    );
    expect(cardSubtitle(host, "language-record-language_en")).toBe(
      "C2, proficient",
    );
    expect(host.textContent).not.toContain(" | ");
    expect(host.textContent).not.toContain("Linkedin");
  });

  it("leaves out the heading of an empty group", () => {
    const host = render(
      <SupportingDetailHarness
        profile={createTestProfile({
          spokenLanguages: [
            { id: "language_en", language: "English" } as never,
          ],
        })}
      />,
    );
    expect(
      [...host.querySelectorAll("h3")].map((heading) =>
        heading.textContent?.replace(/\d+$/, ""),
      ),
    ).toEqual(["Languages"]);
  });
});
