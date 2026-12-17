// @vitest-environment jsdom

import {
  ResumeDraftSchema,
  type FoundJob,
  type JobListQueryInput,
  type ResumeCommandInput,
  type ResumeCommandName,
  type ResumeDraft,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createPreferencesStore,
  createResumeStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createResumeCommandReads } from "@nestor/job-finder/resumes";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import { ResumeDiffPanel } from "./resume-diff-panel";
import { ShortlistedScreen } from "./shortlisted-screen";

function makeAggressiveDraft(jobId: number): ResumeDraft {
  const ts = "2026-12-13T10:00:00.000Z";
  return ResumeDraftSchema.parse({
    id: `draft-agg-${jobId}`,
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
          { id: "sk1", text: "TypeScript", included: true, origin: "ai_generated", sortOrder: 0, updatedAt: ts, sourceRefs: [] },
          { id: "sk2", text: "React", included: true, origin: "ai_generated", sortOrder: 1, updatedAt: ts, sourceRefs: [] },
          { id: "sk3", text: "Next.js", included: true, origin: "ai_generated", sortOrder: 2, updatedAt: ts, sourceRefs: [] },
          { id: "sk4", text: "NestJS", included: true, origin: "ai_generated", sortOrder: 3, updatedAt: ts, sourceRefs: [] },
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

describe("Aggressive one-pass review and exact-draft approval UX", () => {
  it("reviews a skill and its mentions in one undoable edit without rewriting other claims", () => {
    const onChange = vi.fn();
    const draft = makeAggressiveDraft(1);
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
              achievements: [
                "Built React SPA pages and TypeScript API clients.",
              ],
            },
          ],
        } as unknown as NonNullable<
          Parameters<typeof ResumeDiffPanel>[0]["baseProfile"]
        >}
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
    );
    expect(summaryCard).toBeTruthy();
    expect(summaryCard?.textContent).toContain("Proposed assumptions (4)");
    expect(summaryCard?.textContent).toContain(
      "never saved to your Profile",
    );
    expect(summaryCard?.textContent).toContain(
      "Proposed Next.js, NestJS, and rounded 3+ years",
    );
    expect(
      screen.getByText("Proposed skills (not in your Profile)"),
    ).toBeTruthy();
    expect(
      document.querySelector('[data-proposed-assumption="summary:text"]'),
    ).toBeTruthy();
    expect(
      document.querySelector('[data-proposed-assumption="b1"]'),
    ).toBeTruthy();

    // The chip, summary and experience stay unchanged until the wording is chosen.
    fireEvent.click(
      screen.getByRole("button", { name: "Remove proposed skill NestJS" }),
    );
    expect(onChange).not.toHaveBeenCalled();
    const review = within(screen.getByRole("dialog", { name: "Remove NestJS?" }));
    fireEvent.click(review.getByRole("button", { name: "Remove mentions from editable text" }));
    expect(onChange).not.toHaveBeenCalled();
    const summary = review.getByRole("textbox", { name: "Summary" });
    expect((summary as HTMLTextAreaElement).value).not.toContain("NestJS");
    fireEvent.change(summary, {
      target: { value: "TypeScript engineer building Next.js applications." },
    });
    fireEvent.click(review.getByRole("button", { name: "Save changes" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const updatedDraft = onChange.mock.calls[0]![0] as ResumeDraft;
    expect(updatedDraft.sections[0]?.text).toBe("TypeScript engineer building Next.js applications.");
    expect(updatedDraft.sections[1]?.entries[0]?.bullets[0]?.text).not.toContain("NestJS");
    expect(updatedDraft.sections[1]?.entries[0]?.bullets[0]?.origin).toBe("user_edited");
    expect(updatedDraft.writerReview).toEqual(draft.writerReview);
    expect(draft.sections[0]?.text).toContain("NestJS");
    expect(
      updatedDraft.sections[2]?.bullets.find((b) => b.text === "NestJS")
        ?.included,
    ).toBe(false);
  });

  it("requires individual exact-draft approval for Aggressive in Shortlisted while keeping Tailored autonomous and bulk-approvable", async () => {
    const store: JobStore = openJobStore(":memory:");
    try {
      const jobs: FoundJob[] = [
        {
          title: "Next.js & NestJS Engineer",
          company: "Aggressive Target Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://synthetic.test/jobs/agg",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Synthetic Board",
          sourceJobId: "agg",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "TypeScript, Next.js, and NestJS.",
        },
        {
          title: "Frontend TypeScript Engineer",
          company: "Tailored Target Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://synthetic.test/jobs/tailored",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Synthetic Board",
          sourceJobId: "tailored",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "TypeScript and React.",
        },
      ];
      const ids = store.saveFoundJobs({ searchId: null, jobs }).ids;
      const [aggId, tailoredId] = ids as [number, number];
      store.setStage(ids, "shortlisted");

      const resumes = createResumeStore(store);
      const applications = createApplicationStore(store);
      resumes.startWriting(aggId, "aggressive");
      resumes.finishWriting(aggId, makeAggressiveDraft(aggId));
      resumes.startWriting(tailoredId, "tailored");
      resumes.finishWriting(
        tailoredId,
        ResumeDraftSchema.parse({
          id: `draft-tailored-${tailoredId}`,
          jobId: String(tailoredId),
          status: "draft",
          templateId: "classic_ats",
          createdAt: "2026-12-13T10:00:00.000Z",
          updatedAt: "2026-12-13T10:00:00.000Z",
        }),
      );

      const reads = createResumeCommandReads(store, () => []);
      const approveCalls: Array<{ jobId: number; expectedUpdatedAt?: string }> =
        [];
      const applyCalls: unknown[] = [];

      Object.assign(window, {
        nestor: {
          jobs: {
            onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
              store.onChange(listener),
            run: (name: string) => {
              if (name === "get_profile") {
                return Promise.resolve({
                  fields: {
                    headline: "TypeScript Engineer",
                    summary:
                      "TypeScript engineer with 2 years building React web applications.",
                  },
                  lists: {
                    skills: ["TypeScript", "React"],
                  },
                });
              }
              return Promise.resolve(null);
            },
          },
          resumes: {
            preview: () =>
              Promise.resolve({
                html: "<html><head></head><body>Preview</body></html>",
                pageCount: 1,
                width: 612,
                height: 792,
              }),
            run: (
              name: ResumeCommandName,
              input: ResumeCommandInput<ResumeCommandName>,
            ) => {
              if (name === "list_shortlisted")
                return Promise.resolve(
                  reads.list(input as JobListQueryInput),
                );
              if (name === "get_resume")
                return Promise.resolve(
                  reads.get((input as { jobId: number }).jobId),
                );
              if (name === "approve_resume") {
                const payload = input as {
                  jobId: number;
                  expectedUpdatedAt?: string;
                };
                approveCalls.push(payload);
                return Promise.resolve(
                  resumes.approve(
                    payload.jobId,
                    `/tmp/resume-${payload.jobId}.pdf`,
                    "a".repeat(64),
                    payload.expectedUpdatedAt,
                  ),
                );
              }
              return Promise.resolve(null);
            },
          },
          applications: {
            run: (name: string, input: unknown) => {
              if (name === "apply_to_jobs") {
                applyCalls.push(input);
                return Promise.resolve(
                  applications.applyJobs(
                    input as Parameters<typeof applications.applyJobs>[0],
                  ),
                );
              }
              return Promise.resolve(null);
            },
          },
        },
      });

      render(
        <MemoryRouter>
          <ToastProvider>
            <ShortlistedScreen />
          </ToastProvider>
        </MemoryRouter>,
      );

      // Aggressive row shows "Needs approval" badge.
      const aggRow = await screen.findByRole("button", {
        name: /^Next\.js & NestJS Engineer,.*Needs approval$/,
      });
      fireEvent.click(aggRow);

      const aggPane = within(
        await screen.findByRole("region", {
          name: "Resume for Next.js & NestJS Engineer",
        }),
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-aggressive-approval-banner]"),
        ).toBeTruthy(),
      );
      // Direct unapproved Apply is hidden for Aggressive; Approve & apply is available.
      expect(aggPane.queryByRole("button", { name: /^Apply$/ })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Apply to Tailored Target Co" }).title,
      ).toBe("Apply to Frontend TypeScript Engineer at Tailored Target Co");
      expect(
        aggPane.getByRole("button", { name: "Approve & apply" }),
      ).toBeTruthy();

      // Switch to Tailored row: direct unapproved Apply stays available!
      const tailoredRow = screen.getByRole("button", {
        name: /^Frontend TypeScript Engineer,/,
      });
      fireEvent.click(tailoredRow);
      const tailoredPane = within(
        await screen.findByRole("region", {
          name: "Resume for Frontend TypeScript Engineer",
        }),
      );
      expect(
        await tailoredPane.findByRole("button", { name: "Apply" }),
      ).toHaveProperty("disabled", false);

      // Select all on To review -> bulk bar warns that Aggressive needs individual review
      // and bulk Approve approves ONLY the Tailored job.
      const list = screen.getByRole("region", { name: "Resumes to review" });
      fireEvent.click(within(list).getByRole("button", { name: "Select" }));
      fireEvent.click(
        within(list).getByRole("checkbox", { name: /Select all 2 jobs/i }),
      );
      expect(
        await screen.findByText(/1 Aggressive needs individual review/),
      ).toBeTruthy();

      fireEvent.click(
        within(list).getByRole("button", { name: "Approve 1 of 2 selected" }),
      );
      await waitFor(() => expect(approveCalls).toHaveLength(1));
      expect(approveCalls[0]?.jobId).toBe(tailoredId);
      expect(resumes.get(aggId)?.approvedAt).toBeNull();

      // Now open the remaining Aggressive job and approve it individually:
      // single approval sends expectedUpdatedAt for the exact draft.
      const remainingAggRow = await screen.findByRole("button", {
        name: /^Next\.js & NestJS Engineer,.*Needs approval$/,
      });
      fireEvent.click(remainingAggRow);
      const exactUpdatedAt = resumes.get(aggId)!.updatedAt;
      const openAggPane = within(
        await screen.findByRole("region", {
          name: "Resume for Next.js & NestJS Engineer",
        }),
      );
      fireEvent.click(
        await openAggPane.findByRole("button", { name: "Approve Aggressive" }),
      );
      await waitFor(() => expect(approveCalls).toHaveLength(2));
      expect(approveCalls[1]).toEqual({
        jobId: aggId,
        expectedUpdatedAt: exactUpdatedAt,
      });
      expect(resumes.get(aggId)?.approvedAt).toBeTruthy();
    } finally {
      store.close();
    }
  });

  it("flushes edits and passes the new exact updatedAt on immediate Aggressive approval, and offers stale recovery when writeResumesOnShortlist is off", async () => {
    const store: JobStore = openJobStore(":memory:");
    try {
      const preferences = createPreferencesStore(store);
      preferences.settings.patch({
        fields: {
          writeResumesOnShortlist: false,
          resumeApplicationMode: "tailored_per_job",
        },
      });
      preferences.goals.patch({ fields: { tailoringMode: "aggressive" } });

      const jobs: FoundJob[] = [
        {
          title: "Editable Aggressive Role",
          company: "Edit Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://synthetic.test/jobs/edit-agg",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Synthetic Board",
          sourceJobId: "edit-agg",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "TypeScript and Next.js.",
        },
        {
          title: "Stale Aggressive Role",
          company: "Stale Co",
          location: "Remote",
          workModes: ["remote"],
          url: "https://synthetic.test/jobs/stale-agg",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Synthetic Board",
          sourceJobId: "stale-agg",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "TypeScript and NestJS.",
        },
      ];
      const [editId, staleId] = store.saveFoundJobs({
        searchId: null,
        jobs,
      }).ids as [number, number];
      store.setStage([editId, staleId], "shortlisted");

      const resumes = createResumeStore(store);
      resumes.startWriting(staleId, "aggressive");
      resumes.finishWriting(staleId, makeAggressiveDraft(staleId));
      resumes.approve(staleId, "/tmp/stale.pdf", "f".repeat(64));
      preferences.settings.patch({
        fields: { fontPreset: "space_grotesk_display" },
      });
      resumes.startWriting(editId, "aggressive");
      resumes.finishWriting(editId, makeAggressiveDraft(editId));

      const reads = createResumeCommandReads(store, () => []);
      const approveCalls: Array<{ jobId: number; expectedUpdatedAt?: string }> =
        [];
      const rewriteCalls: number[] = [];

      Object.assign(window, {
        nestor: {
          jobs: {
            onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
              store.onChange(listener),
            run: (name: string) => {
              if (name === "get_settings") {
                return Promise.resolve({
                  writeResumesOnShortlist: false,
                  resumeApplicationMode: "tailored_per_job",
                });
              }
              if (name === "get_profile_goals") {
                return Promise.resolve({ tailoringMode: "aggressive" });
              }
              if (name === "get_profile") {
                return Promise.resolve({
                  fields: {
                    headline: "TypeScript Engineer",
                    summary: "TypeScript engineer with 2 years building React.",
                  },
                  lists: { skills: ["TypeScript", "React"] },
                });
              }
              return Promise.resolve(null);
            },
          },
          resumes: {
            preview: () =>
              Promise.resolve({
                html: "<html><head></head><body>Preview</body></html>",
                pageCount: 1,
                width: 612,
                height: 792,
              }),
            run: (
              name: ResumeCommandName,
              input: ResumeCommandInput<ResumeCommandName>,
            ) => {
              if (name === "list_shortlisted")
                return Promise.resolve(
                  reads.list(input as JobListQueryInput),
                );
              if (name === "get_resume")
                return Promise.resolve(
                  reads.get((input as { jobId: number }).jobId),
                );
              if (name === "save_resume") {
                const payload = input as {
                  jobId: number;
                  draft: ResumeDraft;
                  expectedUpdatedAt: string;
                };
                return Promise.resolve(
                  resumes.saveDraft(
                    payload.jobId,
                    payload.draft,
                    payload.expectedUpdatedAt,
                  ),
                );
              }
              if (name === "rewrite_resume") {
                const jobId = (input as { jobId: number }).jobId;
                rewriteCalls.push(jobId);
                return Promise.resolve(resumes.get(jobId));
              }
              if (name === "approve_resume") {
                const payload = input as {
                  jobId: number;
                  expectedUpdatedAt?: string;
                };
                approveCalls.push(payload);
                return Promise.resolve(
                  resumes.approve(
                    payload.jobId,
                    `/tmp/resume-${payload.jobId}.pdf`,
                    "b".repeat(64),
                    payload.expectedUpdatedAt,
                  ),
                );
              }
              return Promise.resolve(null);
            },
          },
          applications: {
            run: () => Promise.resolve(null),
          },
        },
      });

      render(
        <MemoryRouter>
          <ToastProvider>
            <ShortlistedScreen />
          </ToastProvider>
        </MemoryRouter>,
      );

      // 1. Open editable Aggressive draft, make an edit (remove proposed skill NestJS),
      //    and immediately click Approve Aggressive BEFORE autosave:
      //    it must flush the edit first AND pass the NEW flushed updatedAt!
      const beforeEditUpdatedAt = resumes.get(editId)!.updatedAt;
      const editRow = await screen.findByRole("button", {
        name: /^Editable Aggressive Role,/,
      });
      fireEvent.click(editRow);
      const pane = within(
        await screen.findByRole("region", {
          name: "Resume for Editable Aggressive Role",
        }),
      );
      const showAssumptions = pane.queryByRole("button", {
        name: "Show assumptions",
      });
      if (showAssumptions) fireEvent.click(showAssumptions);
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Remove proposed skill NestJS",
        }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Remove from Skills only" }),
      );
      fireEvent.click(
        pane.getByRole("button", { name: "Approve Aggressive" }),
      );

      await waitFor(() => expect(approveCalls).toHaveLength(1));
      expect(approveCalls[0]!.jobId).toBe(editId);
      expect(approveCalls[0]!.expectedUpdatedAt).toBeTruthy();
      expect(approveCalls[0]!.expectedUpdatedAt).not.toBe(beforeEditUpdatedAt);
      expect(resumes.get(editId)?.approvedAt).toBeTruthy();

      // 2. Open stale invalidated Aggressive draft under writeResumesOnShortlist=false:
      //    must show the stale recovery banner with an actionable "Write fresh resume" button.
      const staleRow = await screen.findByRole("button", {
        name: /^Stale Aggressive Role,/,
      });
      fireEvent.click(staleRow);
      await waitFor(() =>
        expect(
          document.querySelector("[data-resume-stale-banner]"),
        ).toBeTruthy(),
      );
      const staleBanner = within(
        document.querySelector("[data-resume-stale-banner]") as HTMLElement,
      );
      fireEvent.click(
        staleBanner.getByRole("button", { name: "Write fresh resume" }),
      );
      await waitFor(() => expect(rewriteCalls).toContain(staleId));
    } finally {
      store.close();
    }
  });
});
