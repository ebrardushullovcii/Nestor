// @vitest-environment jsdom

import { ResumeDraftSchema, type ResumeDraft } from "@nestor/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ResumeDiffPanel } from "./resume-diff-panel";
import { findSkillMentions } from "./resume-skill-removal";

function makeProposalDraft(jobId: number): ResumeDraft {
  const ts = "2026-12-13T10:00:00.000Z";
  return ResumeDraftSchema.parse({
    id: `draft-prop-${jobId}`,
    jobId: String(jobId),
    status: "draft",
    templateId: "classic_ats",
    createdAt: ts,
    updatedAt: ts,
    identity: {
      fullName: "Jordan Rivera",
      headline: "Full-Stack TypeScript & Next.js Engineer",
      email: "jordan@synthetic.test",
      phone: null,
      location: "Remote",
      links: [],
    },
    sections: [
      {
        id: "summary",
        kind: "summary",
        label: "Summary",
        included: true,
        origin: "ai_generated",
        sortOrder: 0,
        updatedAt: ts,
        text: "TypeScript engineer with 3+ years delivering React, Next.js, and NestJS web applications.",
        bullets: [],
        entries: [],
        sourceRefs: [
          {
            id: "base-summary",
            sourceKind: "profile",
            sourceId: "profile:summary",
            snippet:
              "TypeScript engineer with 2 years building React web applications.",
          },
        ],
      },
      {
        id: "experience",
        kind: "experience",
        label: "Experience",
        included: true,
        origin: "ai_generated",
        sortOrder: 1,
        updatedAt: ts,
        text: null,
        bullets: [],
        entries: [
          {
            id: "exp_1",
            entryType: "experience",
            profileRecordId: "exp_1",
            title: "Software Engineer",
            subtitle: "Northstar Web",
            location: "Remote",
            dateRange: "2024 - Present",
            summary: null,
            included: true,
            origin: "ai_generated",
            sortOrder: 0,
            updatedAt: ts,
            bullets: [
              {
                id: "b1",
                text: "Built server-rendered Next.js pages and NestJS REST APIs in TypeScript.",
                included: true,
                origin: "ai_generated",
                sortOrder: 0,
                updatedAt: ts,
                sourceRefs: [
                  {
                    id: "base-b1",
                    sourceKind: "profile",
                    sourceId: "experience:exp_1:achievement:0",
                    snippet:
                      "Built React SPA pages and TypeScript API clients.",
                  },
                ],
              },
            ],
            sourceRefs: [],
          },
        ],
        sourceRefs: [],
      },
      {
        id: "skills",
        kind: "skills",
        label: "Skills",
        included: true,
        origin: "ai_generated",
        sortOrder: 2,
        updatedAt: ts,
        text: null,
        bullets: [
          {
            id: "sk1",
            text: "TypeScript",
            included: true,
            origin: "ai_generated",
            sortOrder: 0,
            updatedAt: ts,
            sourceRefs: [],
          },
          {
            id: "sk2",
            text: "React",
            included: true,
            origin: "ai_generated",
            sortOrder: 1,
            updatedAt: ts,
            sourceRefs: [],
          },
          {
            id: "sk3",
            text: "Next.js",
            included: true,
            origin: "ai_generated",
            sortOrder: 2,
            updatedAt: ts,
            sourceRefs: [],
          },
          {
            id: "sk4",
            text: "NestJS",
            included: true,
            origin: "ai_generated",
            sortOrder: 3,
            updatedAt: ts,
            sourceRefs: [],
          },
        ],
        entries: [],
        sourceRefs: [],
      },
    ],
    writerReview: {
      lines: [
        {
          fieldId: "summary:text",
          writtenText:
            "TypeScript engineer with 3+ years delivering React, Next.js, and NestJS web applications.",
          evidenceRefs: ["profile:summary"],
          jobRefs: ["requirements:0"],
          inferred: true,
          assumption:
            "Proposed Next.js, NestJS, and rounded 3+ years from 2 years of TypeScript/React work.",
        },
        {
          fieldId: "b1",
          writtenText:
            "Built server-rendered Next.js pages and NestJS REST APIs in TypeScript.",
          evidenceRefs: ["exp_1:b1"],
          jobRefs: ["responsibilities:0"],
          inferred: true,
          assumption:
            "Proposed adjacent Next.js SSR and NestJS API responsibilities from TypeScript/React history.",
        },
      ],
      sources: [
        {
          id: "profile:summary",
          label: "Profile summary",
          text: "TypeScript engineer with 2 years building React web applications.",
        },
        {
          id: "exp_1:b1",
          label: "Northstar Web",
          text: "Built React SPA pages and TypeScript API clients.",
        },
        {
          id: "job:requirements:0",
          label: "Requirement",
          text: "3+ years TypeScript with Next.js or NestJS.",
        },
        {
          id: "job:responsibilities:0",
          label: "Responsibility",
          text: "Build Next.js pages and NestJS REST APIs.",
        },
      ],
    },
  });
}

afterEach(() => {
  cleanup();
});

describe("Aggressive proposal review presentation, skill notes, and untracked drafts", () => {
  it("shows skill-level proposal notes without double counting, shares repeated notes, and keeps chip removal honest", () => {
    const onChange = vi.fn();
    const draft = makeProposalDraft(2);
    const sharedSkillNote =
      "Proposed Zendesk and Genesys/Ujet from your recorded phone, email, and booking support work.";
    const graphqlNote =
      "Proposed GraphQL from your recorded REST API and TypeScript schema work.";

    draft.sections[2]!.bullets.push(
      {
        id: "sk5",
        text: "GraphQL",
        included: true,
        locked: false,
        origin: "ai_generated",
        sourceRefs: [],
        lastGeneratedContentHash: null,
        updatedAt: draft.updatedAt,
      },
      {
        id: "sk6",
        text: "Zendesk",
        included: true,
        locked: false,
        origin: "ai_generated",
        sourceRefs: [],
        lastGeneratedContentHash: null,
        updatedAt: draft.updatedAt,
      },
      {
        id: "sk7",
        text: "Genesys/Ujet",
        included: true,
        locked: false,
        origin: "ai_generated",
        sourceRefs: [],
        lastGeneratedContentHash: null,
        updatedAt: draft.updatedAt,
      },
    );
    draft.writerReview!.lines.push(
      {
        fieldId: "sk5",
        writtenText: "GraphQL",
        inferred: true,
        assumption: graphqlNote,
        evidenceRefs: ["exp_1:b1"],
        jobRefs: ["keySkills:4"],
      },
      {
        fieldId: "sk6",
        writtenText: "Zendesk",
        inferred: true,
        assumption: sharedSkillNote,
        evidenceRefs: ["profile:summary"],
        jobRefs: ["keySkills:5"],
      },
      {
        fieldId: "sk7",
        writtenText: "Genesys/Ujet",
        inferred: true,
        assumption: sharedSkillNote,
        evidenceRefs: ["profile:summary"],
        jobRefs: ["keySkills:6"],
      },
    );
    draft.writerReview!.sources.push(
      { id: "job:keySkills:4", label: "Listed skill", text: "GraphQL" },
      { id: "job:keySkills:5", label: "Listed skill", text: "Zendesk" },
      { id: "job:keySkills:6", label: "Listed skill", text: "Genesys/Ujet" },
    );

    const baseProfile = {
      headline: "TypeScript Engineer",
      summary:
        "TypeScript engineer with 2 years building React web applications.",
      skills: ["TypeScript", "React"],
      experiences: [
        {
          id: "exp_1",
          title: "Software Engineer",
          company: "Northstar Web",
          achievements: ["Built React SPA pages and TypeScript API clients."],
        },
      ],
    } as unknown as NonNullable<
      Parameters<typeof ResumeDiffPanel>[0]["baseProfile"]
    >;

    const view = render(
      <ResumeDiffPanel
        baseProfile={baseProfile}
        disabled={false}
        draft={draft}
        level="aggressive"
        onChange={onChange}
        onRegenerateWithNote={vi.fn()}
        regenerating={false}
      />,
    );

    const summaryCard = document.querySelector(
      "[data-aggressive-assumptions-summary]",
    )!;
    // Two prose notes, two distinct skill notes and two untracked skills.
    expect(summaryCard.textContent).toContain("Proposed assumptions (6)");

    // Shared note appears once in the grouped summary item rather than repeated per skill.
    const sharedGroups = summaryCard.querySelectorAll(
      '[data-shared-assumption-group="true"]',
    );
    expect(sharedGroups).toHaveLength(1);
    expect(sharedGroups[0]?.textContent).toContain(sharedSkillNote);
    expect(sharedGroups[0]?.textContent).toContain("Skill · Zendesk");
    expect(sharedGroups[0]?.textContent).toContain("Skill · Genesys/Ujet");

    // Chip removal offers a review of remaining mentions.
    const skillsSection = document.querySelector<HTMLElement>(
      '[data-diff-section="skills"]',
    )!;
    expect(skillsSection.textContent).toContain(
      "Select a skill to remove it and review mentions in your resume.",
    );
    expect(skillsSection.textContent).toContain(graphqlNote);

    // Expandable sources on the shared skill group expose the exact Profile & Listing sources.
    fireEvent.click(
      within(skillsSection).getByText("Writer sources · Proposed skills"),
    );
    expect(within(skillsSection).getByText("Genesys/Ujet")).toBeTruthy();

    // Removing a tracked skill chip hides only that skill bullet and preserves writerReview.
    fireEvent.click(
      screen.getByRole("button", { name: "Remove proposed skill GraphQL" }),
    );
    expect(onChange).toHaveBeenCalledTimes(1);
    const afterRemove = onChange.mock.calls[0]![0] as ResumeDraft;
    expect(
      afterRemove.sections[2]?.bullets.find((b) => b.id === "sk5")?.included,
    ).toBe(false);
    expect(afterRemove.writerReview).toEqual(draft.writerReview);
    // Prose summary & experience bullet remain untouched (no code keyword stripping).
    expect(afterRemove.sections[0]?.text).toBe(draft.sections[0]?.text);
    expect(afterRemove.sections[1]?.entries[0]?.bullets[0]?.text).toBe(
      draft.sections[1]?.entries[0]?.bullets[0]?.text,
    );

    // Rerendering with the removed skill drops the count from 6 to 5.
    view.rerender(
      <ResumeDiffPanel
        baseProfile={baseProfile}
        disabled={false}
        draft={afterRemove}
        level="aggressive"
        onChange={onChange}
        onRegenerateWithNote={vi.fn()}
        regenerating={false}
      />,
    );
    expect(
      document.querySelector("[data-aggressive-assumptions-summary]")
        ?.textContent,
    ).toContain("Proposed assumptions (5)");
  });

  it("finds literal skill names in shown text without matching partial words or changing locked wording", () => {
    const draft = makeProposalDraft(4);
    draft.sections[0]!.text = "C++ developer with Go tooling.";
    draft.sections[0]!.locked = true;
    const entry = draft.sections[1]!.entries[0]!;
    entry.summary = "Maintained C# and GoLang tools.";
    entry.bullets[0]!.text = "Delivered a C++ tool.";
    entry.bullets[0]!.included = false;
    expect(findSkillMentions(draft, "C++")).toMatchObject([
      { label: "Summary", locked: true },
    ]);
    expect(findSkillMentions(draft, "C")).toHaveLength(0);
    expect(findSkillMentions(draft, "Go")).toHaveLength(1);
    expect(findSkillMentions(draft, "C#")).toMatchObject([
      { label: "Experience · Software Engineer · Summary", locked: false },
    ]);
  });

  it("never claims zero assumptions on untracked older Aggressive drafts", () => {
    const draft = makeProposalDraft(3);
    delete draft.writerReview;
    render(
      <ResumeDiffPanel
        disabled={false}
        draft={draft}
        level="aggressive"
        onChange={vi.fn()}
        onRegenerateWithNote={vi.fn()}
        regenerating={false}
      />,
    );

    const summaryCard = document.querySelector(
      "[data-aggressive-assumptions-summary]",
    )!;
    expect(summaryCard.textContent).toContain(
      "Aggressive draft — proposal notes unavailable",
    );
    expect(summaryCard.textContent).toContain(
      "This older draft has no saved per-claim proposal notes",
    );
    expect(summaryCard.textContent).not.toContain("Proposed assumptions (0)");
    expect(summaryCard.textContent).not.toContain(
      "No proposed assumptions remain",
    );
  });

  it("drops reverted base prose from active proposals while keeping recorded facts distinct", () => {
    const draft = makeProposalDraft(4);
    draft.sections[0]!.text =
      "TypeScript engineer with 2 years building React web applications.";
    draft.sections[1]!.entries[0]!.bullets.push({
      id: "b2",
      text: "Wrote Vitest unit tests for checkout flows.",
      included: true,
      locked: false,
      origin: "ai_generated",
      sourceRefs: [
        {
          id: "base-b2",
          sourceKind: "profile",
          sourceId: "experience:exp_1:achievement:1",
          snippet: "Wrote Vitest unit tests.",
        },
      ],
      lastGeneratedContentHash: null,
      updatedAt: draft.updatedAt,
    });
    draft.writerReview!.lines.push({
      fieldId: "b2",
      writtenText: "Wrote Vitest unit tests for checkout flows.",
      inferred: false,
      evidenceRefs: ["exp_1:b1"],
      jobRefs: [],
    });

    render(
      <ResumeDiffPanel
        baseProfile={{
          headline: "TypeScript Engineer",
          summary:
            "TypeScript engineer with 2 years building React web applications.",
          skills: ["TypeScript", "React", "Next.js", "NestJS"],
          experiences: [
            {
              id: "exp_1",
              title: "Software Engineer",
              company: "Northstar Web",
              achievements: [
                "Built React SPA pages and TypeScript API clients.",
                "Wrote Vitest unit tests.",
              ],
            },
          ],
        } as unknown as NonNullable<
          Parameters<typeof ResumeDiffPanel>[0]["baseProfile"]
        >}
        disabled={false}
        draft={draft}
        level="aggressive"
        onChange={vi.fn()}
        onRegenerateWithNote={vi.fn()}
        regenerating={false}
      />,
    );

    // Only b1 remains active (summary reverted to base; b2 is inferred:false).
    expect(
      document.querySelector("[data-aggressive-assumptions-summary]")
        ?.textContent,
    ).toContain("Proposed assumptions (1)");
    const recordedRow = document.querySelector<HTMLElement>(
      '[data-diff-bullet="b2"]',
    )!;
    expect(
      recordedRow.querySelector('[data-proposed-assumption="b2"]'),
    ).toBeNull();
    fireEvent.click(within(recordedRow).getByText("Writer sources"));
    expect(
      within(recordedRow).getByText(
        "Backed by explicitly recorded Profile facts.",
      ),
    ).toBeTruthy();
  });

  it("keeps Changes count aligned with Proposed assumptions and shows dated Profile evidence before long job descriptions", () => {
    const draft = makeProposalDraft(5);
    const longDescription =
      "MedBridge Care is hiring a Backend Engineer for our patient intake and scheduling platform. ".repeat(
        6,
      );
    draft.writerReview = {
      lines: [
        {
          fieldId: "summary:text",
          writtenText: draft.sections[0]!.text!,
          inferred: true,
          assumption:
            "Proposed 3 years and Next.js/NestJS from dated roles and recorded 2 years of TypeScript.",
          evidenceRefs: [
            "profile:skills",
            "experience:exp_1:role",
            "profile:yearsExperience",
          ],
          jobRefs: ["description"],
        },
        {
          fieldId: "b1",
          writtenText: draft.sections[1]!.entries[0]!.bullets[0]!.text,
          inferred: true,
          assumption: "Proposed Next.js and NestJS from React SPA work.",
          evidenceRefs: ["exp_1:b1"],
          jobRefs: ["description"],
        },
        {
          fieldId: "sk3",
          writtenText: "Next.js",
          inferred: true,
          assumption: "Proposed Next.js from React work.",
          evidenceRefs: ["profile:skills"],
          jobRefs: ["description"],
        },
        {
          fieldId: "sk4",
          writtenText: "NestJS",
          inferred: true,
          assumption: "Proposed NestJS from TypeScript API work.",
          evidenceRefs: ["profile:skills"],
          jobRefs: ["description"],
        },
        {
          fieldId: "headline",
          writtenText: draft.identity!.headline!,
          inferred: true,
          assumption: "Target-role headline aligned to listing.",
          evidenceRefs: ["profile:headline"],
          jobRefs: ["description"],
        },
      ],
      sources: [
        {
          id: "job:description",
          label: "Job description",
          text: longDescription,
        },
        {
          id: "profile:skills",
          label: "Profile · Skills",
          text: "TypeScript, React",
        },
        {
          id: "experience:exp_1:role",
          label: "Software Engineer · Northstar Web · Role dates",
          text: "Software Engineer · Northstar Web · Start: 2024-01 · Current role",
        },
        {
          id: "profile:yearsExperience",
          label: "Profile · Career tenure",
          text: "Total professional experience across roles: 2 years.",
        },
        {
          id: "exp_1:b1",
          label: "Software Engineer · Northstar Web",
          text: "Built React SPA pages and TypeScript API clients.",
        },
        {
          id: "profile:headline",
          label: "Profile · Headline",
          text: "TypeScript Engineer",
        },
      ],
    };

    render(
      <ResumeDiffPanel
        baseProfile={{
          headline: "TypeScript Engineer",
          summary:
            "TypeScript engineer with 2 years building React web applications.",
          skills: ["TypeScript", "React"],
          experiences: [
            {
              id: "exp_1",
              title: "Software Engineer",
              company: "Northstar Web",
              achievements: ["Built React SPA pages and TypeScript API clients."],
            },
          ],
        } as unknown as NonNullable<
          Parameters<typeof ResumeDiffPanel>[0]["baseProfile"]
        >}
        disabled={false}
        draft={draft}
        level="aggressive"
        onChange={vi.fn()}
        onRegenerateWithNote={vi.fn()}
        regenerating={false}
      />,
    );

    // 1 headline + 1 summary + 1 bullet + 2 added skills = 5 changes; 5 proposed assumptions (never Changes < Assumptions).
    expect(
      screen.getByText(/5 changes in this draft · 5 proposed assumptions/),
    ).toBeTruthy();

    const summarySection = document.querySelector<HTMLElement>(
      '[data-diff-section="summary"]',
    )!;
    fireEvent.click(
      within(summarySection).getByText("Writer sources · Proposed assumption"),
    );

    const profileBlock = summarySection.querySelector<HTMLElement>(
      "[data-writer-profile-sources]",
    )!;
    const jobBlock = summarySection.querySelector<HTMLElement>(
      "[data-writer-job-sources]",
    )!;
    expect(profileBlock).toBeTruthy();
    expect(jobBlock).toBeTruthy();
    // Recorded Profile evidence precedes Target listing in the DOM.
    expect(
      Boolean(
        profileBlock.compareDocumentPosition(jobBlock) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    // Career tenure and dated role timeline are prioritized ahead of generic profile skills.
    const profileText = profileBlock.textContent ?? "";
    expect(profileText.indexOf("Profile · Career tenure")).toBeGreaterThan(-1);
    expect(profileText.indexOf("Start: 2024-01")).toBeGreaterThan(
      profileText.indexOf("Profile · Career tenure"),
    );
    expect(profileText.indexOf("Profile · Skills")).toBeGreaterThan(
      profileText.indexOf("Start: 2024-01"),
    );
    // Long job description is collapsed inside a nested <details> so it never buries dated Profile evidence.
    const collapsedJob = jobBlock.querySelector<HTMLDetailsElement>(
      '[data-collapsible-source="job:description"]',
    );
    expect(collapsedJob).toBeTruthy();
    expect(collapsedJob?.open).toBe(false);
    expect(collapsedJob?.textContent).toContain("Job description · Show full text");
  });

  it("lets the reviewer jump straight to inline editing from Proposed assumptions and keeps approval actions visible in expanded review", () => {
    const draft = makeProposalDraft(99);
    const onApprove = vi.fn();
    render(
      <ResumeDiffPanel
        baseProfile={{
          headline: "TypeScript Engineer",
          summary:
            "TypeScript engineer with 2 years building React web applications.",
          skills: ["TypeScript", "React"],
          experiences: [
            {
              id: "exp_1",
              title: "Software Engineer",
              company: "Northstar Web",
              achievements: ["Built React SPA pages and TypeScript API clients."],
            },
          ],
        } as unknown as NonNullable<
          Parameters<typeof ResumeDiffPanel>[0]["baseProfile"]
        >}
        disabled={false}
        draft={draft}
        expanded
        level="aggressive"
        onChange={vi.fn()}
        onExpandChange={vi.fn()}
        onRegenerateWithNote={vi.fn()}
        regenerating={false}
        reviewActions={
          <button onClick={onApprove} type="button">
            Approve Aggressive
          </button>
        }
      />,
    );

    const approveBtn = screen.getByRole("button", {
      name: "Approve Aggressive",
    });
    expect(approveBtn).toBeTruthy();
    fireEvent.click(approveBtn);
    expect(onApprove).toHaveBeenCalledTimes(1);

    const editSummaryFromIndex = document.querySelector<HTMLButtonElement>(
      '[data-edit-proposal="summary:text"]',
    );
    expect(editSummaryFromIndex).toBeTruthy();
    expect(editSummaryFromIndex?.className).toContain("whitespace-nowrap");
    expect(editSummaryFromIndex?.className).toContain("shrink-0");
    fireEvent.click(editSummaryFromIndex!);

    const inlineEditor = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit summary text",
    });
    expect(inlineEditor).toBeTruthy();
    expect(inlineEditor.value).toContain("Next.js");
  });
});
