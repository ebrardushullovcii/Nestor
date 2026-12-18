// @vitest-environment jsdom
import {
  JobDetailSchema,
  ResumeDraftSchema,
  type JobCoverLetterState,
  type ResumeLevel,
  type StoredResume,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { ResumePane } from "./resume-pane";
import type { useResume } from "./use-resume";

/**
 * The Shortlisted workspace around the paper: the view the person chose
 * follows them from job to job, a click on the page opens that line in Edit,
 * the job's notes stay one line each, and the cover letter opens from the
 * view row in the paper's place.
 */

const at = "2026-12-18T00:00:00.000Z";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  delete (window as { nestor?: unknown }).nestor;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function jobDetail(id: number) {
  return JobDetailSchema.parse({
    id,
    stage: "shortlisted",
    stageChangedAt: at,
    stageNote: null,
    title: `Synthetic analyst ${id}`,
    company: "Synthetic employer",
    location: "Remote",
    workModes: ["remote"],
    salaryText: null,
    fitScore: null,
    fitSummary: null,
    postedAt: null,
    foundAt: at,
    searchId: null,
    sourceLabel: "Replica",
    sourceCount: 1,
    url: `https://example.test/jobs/${id}`,
    applyUrl: null,
    seenAt: at,
    description: "Synthetic listing",
    summary: null,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
  });
}

function draftFor(id: number) {
  return ResumeDraftSchema.parse({
    id: `draft-${id}`,
    jobId: String(id),
    status: "draft",
    templateId: "classic_ats",
    createdAt: at,
    updatedAt: at,
    sections: [
      {
        id: "roles",
        kind: "experience",
        label: "Experience",
        origin: "imported",
        sortOrder: 0,
        updatedAt: at,
        entries: [
          {
            id: "lead",
            entryType: "experience",
            title: "Lead analyst",
            subtitle: "Synthetic Co",
            sortOrder: 0,
            updatedAt: at,
            origin: "imported",
          },
        ],
      },
    ],
  });
}

/** One job's `useResume` view: written, or still waiting to be written. */
function viewFor(
  id: number,
  options: { level?: ResumeLevel; written?: boolean } = {},
) {
  const written = options.written ?? true;
  const draft = written ? draftFor(id) : null;
  const resume: StoredResume = {
    jobId: id,
    level: options.level ?? "tailored",
    state: written ? "ready" : "queued",
    updatedAt: at,
    draft,
    approvedAt: null,
    error: null,
    previousLevel: null,
    levelChangeId: null,
    pdfPath: null,
    pdfSha256: null,
  };
  return {
    job: jobDetail(id),
    resume,
    draft,
    templates: [],
    dirty: false,
    saveStatus: "saved",
    saveError: null,
    preview: written ? { html: "<p>Page</p>", pageCount: 1 } : null,
    previewError: null,
    redraw: vi.fn(),
    loadError: null,
    edit: vi.fn(),
    undo: null,
    redo: null,
    flush: vi.fn(() => Promise.resolve()),
    latestUpdatedAt: () => at,
    saveMyEdits: vi.fn(() => Promise.resolve()),
    loadSaved: vi.fn(),
    refresh: vi.fn(() => Promise.resolve()),
  } satisfies ReturnType<typeof useResume>;
}

type PaneProps = Partial<ComponentProps<typeof ResumePane>>;

function showPane(view: ReturnType<typeof viewFor>, props: PaneProps = {}) {
  const ui = (next: ReturnType<typeof viewFor>, more: PaneProps) => (
    <MemoryRouter initialEntries={["/job-finder/review-queue"]}>
      <ToastProvider>
        <ResumePane
          applying={false}
          approving={false}
          onApply={() => undefined}
          onApprove={() => undefined}
          onMoveBack={() => undefined}
          view={next}
          {...more}
        />
      </ToastProvider>
    </MemoryRouter>
  );
  const rendered = render(ui(view, props));
  return {
    ...rendered,
    showJob: (next: ReturnType<typeof viewFor>, more: PaneProps = {}) =>
      rendered.rerender(ui(next, more)),
  };
}

const views = () =>
  within(screen.getByRole("group", { name: "Read or edit the resume" }));
const pressed = () =>
  views()
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);
const changesShown = () =>
  screen.queryByRole("complementary", { name: "Changed from your base" });

describe("the view the person chose follows them from job to job", () => {
  it("keeps Changes on the next job, shows the page where there is nothing to compare yet, and keeps the choice for the job after", () => {
    const { showJob } = showPane(viewFor(7));
    expect(pressed()).toEqual(["Resume"]);
    fireEvent.click(views().getByRole("button", { name: /^Changes/ }));
    expect(pressed()).toEqual([expect.stringMatching(/^Changes/)]);
    expect(changesShown()).toBeTruthy();

    showJob(viewFor(8));
    expect(pressed()).toEqual([expect.stringMatching(/^Changes/)]);
    expect(changesShown()).toBeTruthy();

    // Not written yet: its page (a skeleton) shows, never an empty review.
    showJob(viewFor(9, { written: false }));
    expect(changesShown()).toBeNull();
    expect(document.querySelector("[data-resume-writing]")).toBeTruthy();

    showJob(viewFor(10));
    expect(pressed()).toEqual([expect.stringMatching(/^Changes/)]);
    expect(changesShown()).toBeTruthy();
  });

  it("keeps Edit and Resume too, and an Aggressive draft opens on its changes only until the person has chosen", () => {
    const { showJob, unmount } = showPane(viewFor(7));
    fireEvent.click(views().getByRole("button", { name: "Edit" }));
    showJob(viewFor(8));
    expect(pressed()).toEqual(["Edit"]);
    expect(
      document.querySelector("[data-resume-mode]")?.getAttribute("data-resume-mode"),
    ).toBe("edit");

    fireEvent.click(views().getByRole("button", { name: "Resume" }));
    showJob(viewFor(11, { level: "aggressive" }));
    expect(pressed()).toEqual(["Resume"]);
    expect(changesShown()).toBeNull();
    unmount();

    // A fresh workspace with no choice yet: the Aggressive review opens.
    showPane(viewFor(11, { level: "aggressive" }));
    expect(pressed()).toEqual([expect.stringMatching(/^Changes/)]);
  });
});

/** jsdom draws no srcdoc: write the renderer's preview markup into the frame. */
function loadPreview(markup: string) {
  const frame = document.querySelector("iframe")!;
  const doc = frame.contentDocument!;
  doc.body.innerHTML = markup;
  fireEvent.load(frame);
  return doc;
}

describe("a click on the page opens that line in Edit", () => {
  it("switches to Edit, passes the clicked field to the editor, focuses it and outlines it on the page", async () => {
    showPane(viewFor(7));
    const doc = loadPreview(
      `<article data-resume-section-id="roles" data-resume-entry-id="lead">
        <span data-resume-section-id="roles" data-resume-entry-id="lead" data-resume-target-id="entry:roles:lead:subtitle">Synthetic Co</span>
      </article>`,
    );
    fireEvent.click(doc.querySelector("span")!);

    expect(pressed()).toEqual(["Edit"]);
    expect(
      document.querySelector("[data-resume-mode]")?.getAttribute("data-resume-mode"),
    ).toBe("edit");
    await waitFor(() =>
      expect(
        (document.activeElement as HTMLElement | null)?.dataset
          .resumeEditorTarget,
      ).toBe("entry:roles:lead:subtitle"),
    );
    expect((document.activeElement as HTMLInputElement).value).toBe(
      "Synthetic Co",
    );
    expect(
      doc.querySelector("[data-resume-selected]")?.getAttribute(
        "data-resume-target-id",
      ),
    ).toBe("entry:roles:lead:subtitle");
  });

  it("brings the same line back when it is clicked again after the person moved on", async () => {
    showPane(viewFor(7));
    const doc = loadPreview(
      `<span data-resume-section-id="roles" data-resume-entry-id="lead" data-resume-target-id="entry:roles:lead:title">Lead analyst</span>`,
    );
    const title = () =>
      document.querySelector<HTMLInputElement>(
        '[data-resume-editor-target="entry:roles:lead:title"]',
      )!;
    fireEvent.click(doc.querySelector("span")!);
    await waitFor(() => expect(document.activeElement).toBe(title()));
    title().blur();
    expect(document.activeElement).not.toBe(title());
    fireEvent.click(doc.querySelector("span")!);
    await waitFor(() => expect(document.activeElement).toBe(title()));
  });
});

describe("the job's notes stay one line each above the paper", () => {
  const note =
    "You live in Kosovo and this job requires current UK residence. The posting says applicants must already hold the right to work there.";

  it("shows the eligibility note on one line with its details a press away", () => {
    // jsdom has no layout: the note's line is narrower than its words.
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(900);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
    showPane(viewFor(7), { eligibilityNote: note });
    const strip = document.querySelector<HTMLElement>(
      "[data-shortlist-eligibility]",
    )!;
    expect(within(strip).getByText("Work eligibility")).toBeTruthy();
    // The whole note is on the page (read aloud, found by search), cut to a line.
    const text = within(strip).getByText(note);
    expect(text.className).toContain("truncate");
    fireEvent.click(
      within(strip).getByRole("button", {
        name: "Show the work eligibility note",
      }),
    );
    const hide = within(strip).getByRole("button", {
      name: "Hide the work eligibility note",
    });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    expect(text.className).not.toContain("truncate");
    fireEvent.click(hide);
    expect(text.className).toContain("truncate");
  });

  it("puts Apply's stop reason in the same strip, labelled, on one line", async () => {
    Object.assign(window, {
      nestor: {
        jobFinder: {
          applicationsForJobs: vi.fn(() =>
            Promise.resolve([{ id: 41, state: "stopped", error: null }]),
          ),
          getApplicationDetails: vi.fn(() =>
            Promise.resolve({
              application: { state: "stopped", error: null },
              summary:
                "You stopped this application before it was sent. Nothing reached the employer.",
              detail: null,
            }),
          ),
          onApplicationsChange: () => () => undefined,
        },
      },
    });
    showPane(viewFor(7), { application: null, eligibilityNote: note });
    const reason = await screen.findByText(
      "You stopped this application before it was sent. Nothing reached the employer.",
    );
    const row = reason.closest<HTMLElement>("[data-apply-failed]")!;
    expect(row.getAttribute("role")).toBe("status");
    expect(within(row).getByText("Apply stopped")).toBeTruthy();
    expect(reason.className).toContain("truncate");
    // One strip, both notes on hairlines.
    const strip = document.querySelector("[data-resume-note-strip]")!;
    expect(strip.querySelectorAll("[data-compact-note]")).toHaveLength(2);
  });
});

describe("the cover letter opens from the view row in the paper's place", () => {
  function letterBridge(letter: JobCoverLetterState) {
    const getJobCoverLetter = vi.fn(() => Promise.resolve(letter));
    Object.assign(window, {
      nestor: {
        jobFinder: {
          getJobCoverLetter,
          saveJobCoverLetter: vi.fn(),
          draftJobCoverLetter: vi.fn(),
        },
      },
    });
    return getJobCoverLetter;
  }

  it("marks a saved letter, opens it in place of the paper, keeps the resume's actions, and goes back from any view", async () => {
    letterBridge({
      text: "Dear Synthetic employer,\n\nMy letter.",
      savedAt: at,
      authorship: "user_edited",
      revision: 1,
    });
    showPane(viewFor(7));
    const toggle = await screen.findByRole("button", {
      name: /^Cover letter,? ?saved$/u,
    });
    expect(toggle.querySelector("[data-cover-letter-dot]")).toBeTruthy();
    // No bar of its own under the paper.
    expect(screen.queryByRole("region", { name: "Cover letter" })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const letter = screen.getByRole("region", { name: "Cover letter" });
    expect(letter.querySelector("[data-letter-text]")?.textContent).toBe(
      "Dear Synthetic employer,\n\nMy letter.",
    );
    expect(within(letter).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(
      within(letter).getByRole("button", { name: "Download PDF" }),
    ).toBeTruthy();
    // The paper waits, hidden, and no view is pressed: each is a way back.
    expect(
      document.querySelector("[data-resume-content]")!.className,
    ).toContain("hidden");
    expect(pressed()).toEqual([]);
    expect(screen.getByRole("button", { name: "PDF" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Export Word (.docx)" }),
    ).toBeTruthy();

    fireEvent.click(views().getByRole("button", { name: "Resume" }));
    expect(screen.queryByRole("region", { name: "Cover letter" })).toBeNull();
    expect(
      document.querySelector("[data-resume-content]")!.className,
    ).not.toContain("hidden");
    expect(pressed()).toEqual(["Resume"]);
  });

  it("offers Write draft for a job with no letter, and the toggle closes it again", async () => {
    const read = letterBridge(null);
    showPane(viewFor(7));
    const toggle = screen.getByRole("button", { name: "Cover letter" });
    await waitFor(() => expect(read).toHaveBeenCalledWith({ jobId: 7 }));
    expect(toggle.querySelector("[data-cover-letter-dot]")).toBeNull();
    fireEvent.click(toggle);
    const letter = screen.getByRole("region", { name: "Cover letter" });
    expect(
      await within(letter).findByRole("button", { name: "Write draft" }),
    ).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByRole("region", { name: "Cover letter" })).toBeNull();
  });
});
