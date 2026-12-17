// @vitest-environment jsdom

import {
  JobDetailSchema,
  ResumeDraftSchema,
  type FoundJob,
  type JobListQueryInput,
  type ResumeDraft,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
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
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/lib/kept-route-visibility";

import {
  computeResumeBaseDiff,
  removeSkillFromDraft,
  restoreSkillInDraft,
  TAILOR_APPLIED_NOTE_SOURCE_ID,
  TAILOR_BASE_PREFIX,
  TAILOR_REASON_PREFIX,
  TAILOR_REWRITE_NOTE_SOURCE_ID,
} from "./resume-diff";
import { ResumeDiffPanel } from "./resume-diff-panel";
import { ResumePane } from "./resume-pane";
import { ShortlistedScreen } from "./shortlisted-screen";
import type { useResume } from "./use-resume";

function buildAnnotatedDraft(): ResumeDraft {
  const now = "2026-12-09T10:00:00.000Z";
  return ResumeDraftSchema.parse({
    id: "draft-diff-1",
    jobId: "7",
    status: "draft",
    templateId: "classic_ats",
    createdAt: now,
    updatedAt: now,
    identity: {
      fullName: "Alex Rivera",
      headline: "Staff Distributed Systems Engineer",
      email: "alex@example.test",
      phone: null,
      location: "Remote",
      links: [],
    },
    sections: [
      {
        id: "section_summary",
        kind: "summary",
        label: "Summary",
        origin: "ai_generated",
        sortOrder: 0,
        updatedAt: now,
        included: true,
        locked: false,
        text: "Distributed systems engineer building resilient Rust and Kubernetes control planes.",
        entries: [],
        bullets: [],
        sourceRefs: [
          {
            id: "meta:note",
            sourceKind: "job",
            sourceId: TAILOR_APPLIED_NOTE_SOURCE_ID,
            snippet: "Emphasize Rust and Kubernetes leadership",
          },
          {
            id: "meta:base-headline",
            sourceKind: "job",
            sourceId: `${TAILOR_BASE_PREFIX}headline`,
            snippet: "Senior Backend Engineer",
          },
          {
            id: "meta:reason-headline",
            sourceKind: "job",
            sourceId: `${TAILOR_REASON_PREFIX}headline`,
            snippet: "Aligned headline with Staff Platform Engineer.",
          },
          {
            id: "meta:base-summary",
            sourceKind: "job",
            sourceId: `${TAILOR_BASE_PREFIX}summary`,
            snippet: "Backend engineer building web APIs and services.",
          },
          {
            id: "meta:reason-summary",
            sourceKind: "job",
            sourceId: `${TAILOR_REASON_PREFIX}summary`,
            snippet:
              "Aligned opening with Staff Platform Engineer and surfaced Rust, Kubernetes.",
          },
        ],
      },
      {
        id: "section_experience",
        kind: "experience",
        label: "Experience",
        origin: "ai_generated",
        sortOrder: 1,
        updatedAt: now,
        included: true,
        locked: false,
        text: null,
        entries: [
          {
            id: "entry_1",
            entryType: "experience",
            origin: "ai_generated",
            sortOrder: 0,
            updatedAt: now,
            profileRecordId: "exp-1",
            title: "Senior Engineer",
            subtitle: "Acme Cloud",
            location: "Remote",
            dateRange: "2022 - Present",
            summary: null,
            included: true,
            locked: false,
            sourceRefs: [],
            bullets: [
              {
                id: "bullet_1",
                text: "Architected Kubernetes control plane services in Rust, cutting p99 latency by 40%.",
                origin: "ai_generated",
                included: true,
                locked: false,
                sourceRefs: [
                  {
                    id: "meta:base-b1",
                    sourceKind: "job",
                    sourceId: `${TAILOR_BASE_PREFIX}bullet`,
                    snippet:
                      "Built backend services and cut p99 latency by 40%.",
                  },
                  {
                    id: "meta:reason-b1",
                    sourceKind: "job",
                    sourceId: `${TAILOR_REASON_PREFIX}bullet`,
                    snippet:
                      "Tailored around Kubernetes, Rust while keeping your quantified result.",
                  },
                ],
                updatedAt: now,
              },
            ],
          },
        ],
        bullets: [],
        sourceRefs: [],
      },
      {
        id: "section_skills",
        kind: "skills",
        label: "Skills",
        origin: "ai_generated",
        sortOrder: 2,
        updatedAt: now,
        included: true,
        locked: false,
        text: null,
        entries: [],
        bullets: [
          {
            id: "skill_1",
            text: "Rust",
            origin: "ai_generated",
            included: true,
            locked: false,
            sourceRefs: [],
            updatedAt: now,
          },
          {
            id: "skill_2",
            text: "Kubernetes",
            origin: "ai_generated",
            included: true,
            locked: false,
            sourceRefs: [],
            updatedAt: now,
          },
        ],
        sourceRefs: [
          {
            id: "meta:base-skills",
            sourceKind: "job",
            sourceId: `${TAILOR_BASE_PREFIX}skills`,
            snippet: JSON.stringify(["TypeScript", "Kubernetes", "GraphQL"]),
          },
          {
            id: "meta:reason-skills",
            sourceKind: "job",
            sourceId: `${TAILOR_REASON_PREFIX}skills`,
            snippet:
              "Added Rust from the posting and trimmed 2 lower-priority skills.",
          },
        ],
      },
    ],
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Changed from your base diff review & Regenerate with note", () => {
  it("computes deterministic headline, summary, experience, and skills diffs with 1-line reasons", () => {
    const diff = computeResumeBaseDiff(buildAnnotatedDraft());
    expect(diff.appliedNote).toBe("Emphasize Rust and Kubernetes leadership");
    expect(diff.headline).toEqual({
      before: "Senior Backend Engineer",
      after: "Staff Distributed Systems Engineer",
      reason: "Aligned headline with Staff Platform Engineer.",
    });
    expect(diff.summary?.before).toBe(
      "Backend engineer building web APIs and services.",
    );
    expect(diff.summary?.reason).toContain("Rust, Kubernetes");
    expect(diff.entries).toHaveLength(1);
    expect(diff.entries[0]?.bulletChanges[0]).toMatchObject({
      kind: "edited",
      before: "Built backend services and cut p99 latency by 40%.",
      reason:
        "Tailored around Kubernetes, Rust while keeping your quantified result.",
    });
    expect(diff.skills?.addedSkills).toEqual(["Rust"]);
    expect(diff.skills?.trimmedSkills).toEqual(["TypeScript", "GraphQL"]);
    // 1 headline + 1 summary + 1 bullet + 1 added skill + 2 trimmed skills = 6
    expect(diff.totalChanges).toBe(6);
  });

  it("supports inline bullet editing, reverting to base, and skill add/remove in ResumeDiffPanel", () => {
    const onChange = vi.fn();
    const onRegenerate = vi.fn();
    const draft = buildAnnotatedDraft();
    render(
      <ResumeDiffPanel
        disabled={false}
        draft={draft}
        onChange={onChange}
        onRegenerateWithNote={onRegenerate}
        regenerating={false}
      />,
    );

    expect(
      screen.getByRole("complementary", { name: "Changed from your base" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Emphasize Rust and Kubernetes leadership/),
    ).toBeTruthy();
    expect(
      screen.queryByText(/while keeping your quantified result/),
    ).toBeNull();

    // Quick inline edit of a bullet updates the draft directly.
    fireEvent.click(screen.getByRole("button", { name: "Edit bullet" }));
    const bulletInput = screen.getByLabelText("Edit bullet text");
    fireEvent.change(bulletInput, {
      target: { value: "Led Rust control plane rollout, cutting p99 by 40%." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const editedDraft = onChange.mock.calls[0]![0] as ResumeDraft;
    expect(editedDraft.sections[1]?.entries[0]?.bullets[0]?.text).toBe(
      "Led Rust control plane rollout, cutting p99 by 40%.",
    );

    // Reverting headline to base restores base headline text.
    fireEvent.click(screen.getByRole("button", { name: "Use base headline" }));
    const revertedDraft = onChange.mock.calls[1]![0] as ResumeDraft;
    expect(revertedDraft.identity?.headline).toBe("Senior Backend Engineer");

    // Restoring a trimmed skill appends/enables it in the skills section.
    fireEvent.click(
      screen.getByRole("button", { name: "Restore skill TypeScript" }),
    );
    const restoredSkillsDraft = onChange.mock.calls[2]![0] as ResumeDraft;
    expect(
      restoredSkillsDraft.sections[2]?.bullets.some(
        (bullet) => bullet.text === "TypeScript" && bullet.included,
      ),
    ).toBe(true);

    // Removing an added skill hides it in the skills section.
    fireEvent.click(screen.getByRole("button", { name: "Remove skill Rust" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Remove from Skills only" }),
    );
    const removedSkillDraft = onChange.mock.calls[3]![0] as ResumeDraft;
    expect(removedSkillDraft.sections[0]?.text).toBe(draft.sections[0]?.text);
    expect(
      removedSkillDraft.sections[2]?.bullets.find(
        (bullet) => bullet.text === "Rust",
      )?.included,
    ).toBe(false);
  });

  it("shows the writer's exact sources, distinguishes edits, and quotes a line for revision", async () => {
    const draft = buildAnnotatedDraft();
    const bullet = draft.sections[1]!.entries[0]!.bullets[0]!;
    const original = bullet.text;
    draft.writerReview = {
      lastRevision: [
        {
          fieldId: "bullet_1",
          before: "My earlier revision.",
          after: original,
        },
      ],
      lines: [
        {
          fieldId: bullet.id,
          writtenText: original,
          inferred: true,
          jobRefs: ["responsibilities:0"],
          evidenceRefs: ["fact", "missing"],
        },
      ],
      sources: [
        {
          id: "job:responsibilities:0",
          label: "Responsibility",
          text: "Manage the control plane.",
        },
        {
          id: "fact",
          label: "Acme Cloud",
          text: "Reduced latency with retries.",
        },
      ],
    };
    const onRegenerate = vi.fn();
    const panel = () => (
      <ResumeDiffPanel
        draft={draft}
        disabled={false}
        regenerating={false}
        onChange={vi.fn()}
        onRegenerateWithNote={onRegenerate}
      />
    );
    const view = render(panel());
    expect(screen.getByText("Last revision · 1 field changed")).toBeTruthy();
    expect(screen.getByText("Before · My earlier revision.")).toBeTruthy();
    expect(screen.getByText(`After · ${original}`)).toBeTruthy();
    expect(screen.getByText("Proposed assumption")).toBeTruthy();
    fireEvent.click(screen.getByText("Writer sources · Proposed assumption"));
    expect(screen.getByText("Manage the control plane.")).toBeTruthy();
    expect(screen.getByText("Reduced latency with retries.")).toBeTruthy();
    expect(screen.getByText("Source unavailable")).toBeTruthy();
    const row = screen.getByText(original).closest("[data-diff-bullet]")!;
    fireEvent.click(
      within(row as HTMLElement).getByRole("button", {
        name: "Request a revision",
      }),
    );
    const input = screen.getByLabelText<HTMLTextAreaElement>("Rewrite note");
    expect(input.value).toContain(original);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, {
      target: { value: input.value + "keep the original scope." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Revise draft" }));
    expect(onRegenerate).toHaveBeenCalledWith(
      expect.stringContaining(original),
    );
    await waitFor(() => expect(input.value).toBe(""));
    bullet.text = "Manually corrected.";
    view.rerender(
      <ResumeDiffPanel
        draft={{ ...draft }}
        disabled={false}
        regenerating={false}
        onChange={vi.fn()}
        onRegenerateWithNote={onRegenerate}
      />,
    );
    expect(
      screen.getByText("Original writer sources · Proposed assumption"),
    ).toBeTruthy();
    expect(screen.getByText("Earlier wording")).toBeTruthy();
    expect(screen.getByText(original)).toBeTruthy();
  });

  it("shows citations on revised fields without a base comparison", () => {
    const draft = buildAnnotatedDraft();
    const fieldId = "entry_1:title";
    draft.writerReview = {
      lastRevision: [{ fieldId, before: "Engineer", after: "Senior Engineer" }],
      lines: [
        {
          fieldId,
          writtenText: "Senior Engineer",
          evidenceRefs: ["role"],
          jobRefs: [],
          inferred: false,
        },
      ],
      sources: [
        { id: "role", label: "Acme", text: "Promoted to Senior Engineer." },
      ],
    };
    const { container } = render(
      <ResumeDiffPanel
        draft={draft}
        onChange={vi.fn()}
        disabled={false}
        regenerating={false}
        onRegenerateWithNote={vi.fn()}
      />,
    );
    const revision = within(
      container.querySelector<HTMLElement>("[data-last-resume-revision]")!,
    );
    fireEvent.click(revision.getByText("Writer sources"));
    expect(revision.getByText("Promoted to Senior Engineer.")).toBeTruthy();
  });

  it("keeps cleared values restorable and shows the exact wording Restore will bring back", () => {
    const draft = buildAnnotatedDraft();
    draft.identity!.headline = null;
    draft.sections[0]!.text = null;
    const bullet = draft.sections[1]!.entries[0]!.bullets[0]!;
    bullet.included = false;
    const change = vi.fn<(next: ResumeDraft) => void>();
    render(
      <ResumeDiffPanel
        draft={draft}
        onChange={change}
        disabled={false}
        regenerating={false}
        onRegenerateWithNote={vi.fn()}
      />,
    );
    expect(screen.getByText("Headline cleared")).toBeTruthy();
    expect(screen.getByText("Summary cleared")).toBeTruthy();
    expect(screen.getByText(bullet.text)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use base headline" }));
    expect(change.mock.calls[0]![0].identity?.headline).toBe(
      "Senior Backend Engineer",
    );
    fireEvent.click(screen.getByRole("button", { name: "Use base summary" }));
    expect(change.mock.calls[1]![0].sections[0]!.text).toBe(
      "Backend engineer building web APIs and services.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Restore bullet" }));
    expect(
      change.mock.calls[2]![0].sections[1]!.entries[0]!.bullets[0],
    ).toMatchObject({ text: bullet.text, included: true });
  });

  it("saves the rewrite note onto draft_json and invokes rewrite_resume on Regenerate with note", async () => {
    const draft = buildAnnotatedDraft();
    const at = "2026-12-09T10:00:00.000Z";
    const job = JobDetailSchema.parse({
      id: 7,
      stage: "shortlisted",
      stageChangedAt: at,
      stageNote: null,
      title: "Staff Platform Engineer",
      company: "Acme Cloud",
      location: "Remote",
      workModes: ["remote"],
      salaryText: null,
      fitScore: 91,
      fitSummary: null,
      postedAt: null,
      foundAt: at,
      searchId: null,
      sourceLabel: "Replica",
      sourceCount: 1,
      url: "https://example.test/jobs/7",
      applyUrl: null,
      seenAt: at,
      description: "Build distributed control planes in Rust and Kubernetes.",
      summary: null,
      seniority: null,
      employmentType: null,
      salary: null,
      facts: {},
      fit: null,
      sightings: [],
    });
    const storedResume = {
      jobId: 7,
      level: "tailored" as const,
      state: "ready" as const,
      updatedAt: at,
      draft,
      approvedAt: null,
      error: null,
      previousLevel: null,
      levelChangeId: null,
      pdfPath: null,
      pdfSha256: null,
    };

    const resumeCalls: Array<{ name: string; input: unknown }> = [];
    Object.assign(window, {
      nestor: {
        jobs: {
          run: vi.fn(() => Promise.resolve(null)),
          onChange: () => () => undefined,
        },
        resumes: {
          run: vi.fn((name: string, input: unknown) => {
            resumeCalls.push({ name, input });
            if (name === "get_resume") {
              return Promise.resolve({
                job,
                resume: storedResume,
                templates: [],
              });
            }
            return Promise.resolve(storedResume);
          }),
          preview: vi.fn(() =>
            Promise.resolve({ html: "<div/>", pageCount: 1 }),
          ),
        },
      },
    });

    const flush = vi.fn(() => Promise.resolve());
    const refresh = vi.fn(() => Promise.resolve());
    const view = {
      job,
      resume: storedResume,
      draft,
      templates: [],
      dirty: false,
      saveStatus: "saved" as const,
      saveError: null,
      preview: { html: "<main>Preview</main>", pageCount: 1 },
      previewError: null,
      redraw: vi.fn(),
      loadError: null,
      edit: vi.fn(),
      undo: null,
      redo: null,
      flush,
      latestUpdatedAt: () => storedResume.updatedAt,
      saveMyEdits: vi.fn(() => Promise.resolve()),
      loadSaved: vi.fn(),
      refresh,
    } satisfies ReturnType<typeof useResume>;

    render(
      <MemoryRouter initialEntries={["/job-finder/review-queue?jobId=7"]}>
        <ToastProvider>
          <ResumePane
            applying={false}
            approving={false}
            onApply={() => undefined}
            onApprove={() => undefined}
            onApproveAndApply={() => undefined}
            onMoveBack={() => undefined}
            view={view}
          />
        </ToastProvider>
      </MemoryRouter>,
    );

    const changes = screen.getByRole("button", { name: /^Changes/ });
    expect(changes.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(changes);
    expect(changes.getAttribute("aria-pressed")).toBe("true");
    const diffAside = screen.getByRole("complementary", {
      name: "Changed from your base",
    });
    const noteInput = within(diffAside).getByLabelText("Rewrite note");
    fireEvent.change(noteInput, {
      target: { value: "Keep it to one page and highlight on-call scale" },
    });
    fireEvent.click(
      within(diffAside).getByRole("button", { name: "Revise draft" }),
    );

    await waitFor(() => {
      expect(resumeCalls.some((call) => call.name === "rewrite_resume")).toBe(
        true,
      );
    });
    expect(flush).toHaveBeenCalledTimes(1);
    const saveCall = resumeCalls.find((call) => call.name === "save_resume");
    expect(saveCall).toBeDefined();
    const savedDraft = (saveCall!.input as { draft: ResumeDraft }).draft;
    const noteRef = savedDraft.sections[0]?.sourceRefs.find(
      (ref) => ref.sourceId === TAILOR_REWRITE_NOTE_SOURCE_ID,
    );
    expect(noteRef?.snippet).toBe(
      "Keep it to one page and highlight on-call scale",
    );
    expect(
      resumeCalls.find((call) => call.name === "rewrite_resume")?.input,
    ).toEqual({ jobId: 7 });
  });

  it("approves and queues Apply on Cmd+Enter and Approve & apply button in Shortlisted > To review", async () => {
    const store: JobStore = openJobStore(":memory:");
    try {
      const jobs: FoundJob[] = [
        {
          title: "Staff Platform Engineer",
          company: "Acme Cloud",
          location: "Remote",
          workModes: ["remote"],
          url: "https://board.example.test/1",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Synthetic board",
          sourceJobId: "1",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Synthetic listing 1",
        },
        {
          title: "Principal Reliability Engineer",
          company: "Beta Systems",
          location: "Remote",
          workModes: ["remote"],
          url: "https://board.example.test/2",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Synthetic board",
          sourceJobId: "2",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Synthetic listing 2",
        },
      ];
      const ids = store.saveFoundJobs({ searchId: null, jobs }).ids;
      store.setStage(ids, "shortlisted");
      const resumes = createResumeStore(store);
      const applications = createApplicationStore(store);
      for (const id of ids) {
        resumes.startWriting(id, "tailored");
        resumes.finishWriting(id, buildAnnotatedDraft());
      }
      const reads = createResumeCommandReads(store, () => []);
      const applyJobs = vi.fn(
        (input: Parameters<typeof applications.applyJobs>[0]) =>
          Promise.resolve(applications.applyJobs(input)),
      );
      const approve = vi.fn((id: number) =>
        Promise.resolve(resumes.approve(id, null)),
      );
      Object.assign(window, {
        nestor: {
          jobs: {
            onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
              store.onChange(listener),
            run: (name: string) =>
              Promise.resolve(
                name === "stage_counts" ? store.stageCounts() : null,
              ),
          },
          resumes: {
            run: (
              name: string,
              input: JobListQueryInput & { jobId: number },
            ) => {
              if (name === "list_shortlisted")
                return Promise.resolve(reads.list(input));
              if (name === "approve_resume") return approve(input.jobId);
              return Promise.resolve(reads.get(input.jobId));
            },
            preview: vi.fn(() =>
              Promise.resolve({ html: "<div/>", pageCount: 1 }),
            ),
          },
          jobFinder: {
            applyJobs,
            applicationsForJobs: () => Promise.resolve([]),
            onApplicationsChange: () => () => undefined,
          },
        },
      });
      Element.prototype.scrollIntoView = () => undefined;
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          observe() {}
          disconnect() {}
        },
      );

      const visibility = createKeptRouteVisibility(false);
      render(
        <MemoryRouter>
          <KeptRouteVisibilityContext.Provider value={visibility}>
            <ToastProvider>
              <ShortlistedScreen />
            </ToastProvider>
          </KeptRouteVisibilityContext.Provider>
        </MemoryRouter>,
      );

      const firstTitle = await screen.findByRole("heading", {
        name: /Engineer/,
      });
      const firstJobId = Number(
        firstTitle
          .closest("[data-job-detail-id]")!
          .getAttribute("data-job-detail-id"),
      );
      expect(
        screen.getByRole("button", { name: "Approve & apply" }),
      ).toBeTruthy();

      // The keyboard shortcut belongs to the open editor. Checking a
      // different row must not approve it or send its application.
      const secondJobId = ids.find((id) => id !== firstJobId)!;
      const list = screen.getByRole("region", { name: "Resumes to review" });
      fireEvent.click(within(list).getByRole("button", { name: "Select" }));
      fireEvent.click(
        within(list).getByRole("checkbox", {
          name: `Select ${store.getJob(secondJobId)!.title}`,
        }),
      );
      fireEvent.keyDown(window, { key: "Enter", metaKey: true });

      await waitFor(() => {
        expect(approve).toHaveBeenCalledWith(firstJobId);
        expect(applyJobs).toHaveBeenCalledWith({
          selection: { ids: [firstJobId] },
        });
      });
      expect(applications.forJobs([firstJobId])[0]?.state).toBe("queued");

      // Clicking "Approve & apply" on the next job does the same.
      expect(applications.forJobs([secondJobId])).toEqual([]);
      expect(resumes.get(secondJobId)?.approvedAt).toBeNull();
      await waitFor(() => {
        expect(
          document
            .querySelector(`[data-job-detail-id="${secondJobId}"]`)
            ?.getAttribute("data-job-detail-id"),
        ).toBe(String(secondJobId));
      });
      fireEvent.click(screen.getByRole("button", { name: "Approve & apply" }));
      await waitFor(() => {
        expect(approve).toHaveBeenCalledWith(secondJobId);
        expect(applyJobs).toHaveBeenCalledWith({
          selection: { ids: [secondJobId] },
        });
      });
    } finally {
      store.close();
    }
  });

  it("reads skills across Core Skills and Additional Skills and restores hidden skills in-place without duplicating", () => {
    const base = buildAnnotatedDraft();
    const withAdditional: ResumeDraft = ResumeDraftSchema.parse({
      ...base,
      sections: [
        ...base.sections.map((section) =>
          section.id === "section_skills"
            ? {
                ...section,
                sourceRefs: [
                  {
                    id: "ref_skills_base",
                    sourceId: `${TAILOR_BASE_PREFIX}skills`,
                    sourceKind: "profile",
                    snippet: JSON.stringify([
                      "TypeScript",
                      "Docker",
                      "Terraform",
                      "GraphQL",
                    ]),
                  },
                ],
                bullets: [
                  {
                    id: "sk_1",
                    text: "TypeScript",
                    origin: "imported",
                    included: true,
                    locked: false,
                    sourceRefs: [],
                    lastGeneratedContentHash: null,
                    updatedAt: "2026-12-09T10:00:00.000Z",
                  },
                ],
              }
            : section,
        ),
        {
          id: "section_additional_skills",
          kind: "skills",
          label: "Additional Skills",
          sortOrder: 4,
          included: true,
          origin: "imported",
          text: null,
          entries: [],
          bullets: [
            {
              id: "sk_add_1",
              text: "Docker",
              origin: "imported",
              included: true,
              locked: false,
              sourceRefs: [],
              lastGeneratedContentHash: null,
              updatedAt: "2026-12-09T10:00:00.000Z",
            },
            {
              id: "sk_add_2",
              text: "Terraform",
              origin: "imported",
              included: false,
              locked: false,
              sourceRefs: [],
              lastGeneratedContentHash: null,
              updatedAt: "2026-12-09T10:00:00.000Z",
            },
          ],
          sourceRefs: [],
          lastGeneratedContentHash: null,
          updatedAt: "2026-12-09T10:00:00.000Z",
        },
      ],
    });

    const diff = computeResumeBaseDiff(withAdditional, null);
    // Docker is visible in Additional Skills, so it must NOT appear under trimmedSkills.
    expect(diff.skills?.visibleSkills).toEqual(["TypeScript", "Docker"]);
    expect(diff.skills?.trimmedSkills).toEqual(["Terraform", "GraphQL"]);

    // Restoring Terraform re-enables the existing bullet in section_additional_skills without appending a duplicate in section_skills.
    const restored = restoreSkillInDraft(
      withAdditional,
      "section_skills",
      "Terraform",
    );
    const coreBullets = restored.sections
      .find((s) => s.id === "section_skills")!
      .bullets.map((b) => b.text);
    expect(coreBullets).toEqual(["TypeScript"]);
    const addTerraform = restored.sections
      .find((s) => s.id === "section_additional_skills")!
      .bullets.find((b) => b.text === "Terraform");
    expect(addTerraform?.included).toBe(true);

    // Removing Docker hides it inside section_additional_skills too.
    const removed = removeSkillFromDraft(restored, "section_skills", "Docker");
    const addDocker = removed.sections
      .find((s) => s.id === "section_additional_skills")!
      .bullets.find((b) => b.text === "Docker");
    expect(addDocker?.included).toBe(false);
  });
});
