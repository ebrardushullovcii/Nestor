// @vitest-environment jsdom

import {
  AI_ACCESS_MESSAGES,
  type DraftJobCoverLetterInput,
  type DraftJobCoverLetterResult,
  type GetJobCoverLetterInput,
  type JobCoverLetter,
  type JobCoverLetterState,
  type SaveJobCoverLetterInput,
  type SaveJobCoverLetterResult,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { buildCoverLetterPdfBytes } from "../applications/sent-review";
import {
  CoverLetterToggle,
  jobCoverLetterFileName,
  ShortlistedCoverLetter,
} from "./shortlisted-cover-letter";

/**
 * The job's letter before Apply: read, drafted, written or edited, copied and
 * downloaded in Shortlisted, and always the letter of the job on screen.
 */

const NORTHFIELD = { id: 1, title: "Product Engineer", company: "Northfield Health" };
const ACORN = { id: 2, title: "Instructional Designer", company: "Acorn" };
const SAVED =
  "Dear Northfield Hiring Team,\n\nI build scheduling tools for clinics.\n\nSincerely,\nSam Rivera";
const DRAFTED =
  "Dear Northfield Hiring Team,\n\nScheduling tools that clinic staff use every day.\n\nSam Rivera";

function letter(text: string, overrides: Partial<JobCoverLetter> = {}): JobCoverLetter {
  return {
    text,
    savedAt: "2026-12-17T09:00:00.000Z",
    authorship: "user_edited",
    revision: 1,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let getJobCoverLetter: ReturnType<
  typeof vi.fn<(input: GetJobCoverLetterInput) => Promise<JobCoverLetterState>>
>;
let saveJobCoverLetter: ReturnType<
  typeof vi.fn<(input: SaveJobCoverLetterInput) => Promise<SaveJobCoverLetterResult>>
>;
let draftJobCoverLetter: ReturnType<
  typeof vi.fn<(input: DraftJobCoverLetterInput) => Promise<DraftJobCoverLetterResult>>
>;
let writeClipboardText: ReturnType<typeof vi.fn>;
let createObjectURL: ReturnType<typeof vi.fn>;

beforeEach(() => {
  getJobCoverLetter = vi.fn<
    (input: GetJobCoverLetterInput) => Promise<JobCoverLetterState>
  >(() => Promise.resolve(null));
  saveJobCoverLetter = vi.fn<
    (input: SaveJobCoverLetterInput) => Promise<SaveJobCoverLetterResult>
  >(({ text }) =>
    Promise.resolve({ saved: true, letter: letter(text.trim(), { revision: 2 }) }),
  );
  draftJobCoverLetter = vi.fn<
    (input: DraftJobCoverLetterInput) => Promise<DraftJobCoverLetterResult>
  >(() =>
    Promise.resolve({
      drafted: true,
      letter: letter(DRAFTED, { authorship: "system_grounded" }),
    }),
  );
  writeClipboardText = vi.fn(() => Promise.resolve({ ok: true }));
  Object.assign(window, {
    nestor: {
      jobFinder: {
        getJobCoverLetter,
        saveJobCoverLetter,
        draftJobCoverLetter,
        writeClipboardText,
      },
    },
  });
  // jsdom has no object URLs; a revoke that fires after a test stays harmless.
  createObjectURL = vi.fn(() => "blob:cover-letter");
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type ShownJob = { id: number; title: string; company: string } | null;

let savedChanges: [number, boolean][] = [];

function show(job: ShownJob = NORTHFIELD, opened = true) {
  savedChanges = [];
  const onSavedChange = (jobId: number, saved: boolean) =>
    savedChanges.push([jobId, saved]);
  const ui = (value: ShownJob, isOpen: boolean) => (
    <ToastProvider>
      <ShortlistedCoverLetter
        job={value}
        onSavedChange={onSavedChange}
        open={isOpen}
      />
    </ToastProvider>
  );
  let current = job;
  let isOpen = opened;
  const view = render(ui(job, opened));
  return {
    ...view,
    showJob: (next: ShownJob) => {
      current = next;
      view.rerender(ui(next, isOpen));
    },
    setOpen: (next: boolean) => {
      isOpen = next;
      view.rerender(ui(current, next));
    },
  };
}

function section() {
  return screen.getByRole("region", { name: "Cover letter" });
}

describe("the job's cover letter in Shortlisted", () => {
  it("is absent without the letter calls, so partial bridges in other screens keep working", () => {
    Object.assign(window, {
      nestor: { jobFinder: { applyJobs: vi.fn() } },
    });
    const { container } = show();
    expect(container.querySelector("[data-shortlisted-cover-letter]")).toBeNull();
    cleanup();
    Object.assign(window, { nestor: undefined });
    expect(
      show().container.querySelector("[data-shortlisted-cover-letter]"),
    ).toBeNull();
  });

  it("is absent with no job open", () => {
    const { container } = show(null);
    expect(container.querySelector("[data-shortlisted-cover-letter]")).toBeNull();
    expect(getJobCoverLetter).not.toHaveBeenCalled();
  });

  it("offers a draft or the person's own words when nothing is saved, without a Saved badge", async () => {
    show();
    const region = section();
    expect(
      await within(region).findByRole("button", { name: "Write draft" }),
    ).toBeTruthy();
    expect(
      within(region).getByRole("button", { name: "Write your own" }),
    ).toBeTruthy();
    expect(within(region).queryByText("Saved")).toBeNull();
    expect(getJobCoverLetter).toHaveBeenCalledExactlyOnceWith({ jobId: 1 });
  });

  it("drafts a letter, shows it as the saved letter Apply uses, and says who wrote it", async () => {
    const pending = deferred<DraftJobCoverLetterResult>();
    draftJobCoverLetter.mockReturnValueOnce(pending.promise);
    show();
    const region = section();
    fireEvent.click(
      await within(region).findByRole("button", { name: "Write draft" }),
    );
    expect(
      within(region).getByRole("button", { name: "Writing draft…" }),
    ).toBeTruthy();
    expect(draftJobCoverLetter).toHaveBeenCalledExactlyOnceWith({ jobId: 1 });
    pending.resolve({
      drafted: true,
      letter: letter(DRAFTED, { authorship: "system_grounded" }),
    });
    await waitFor(() =>
      expect(region.querySelector("[data-letter-text]")?.textContent).toBe(
        DRAFTED,
      ),
    );
    expect(within(region).getByText("Saved")).toBeTruthy();
    const note = region.querySelector("[data-letter-note]")?.textContent ?? "";
    expect(note).toMatch(/^Job Finder’s draft, saved /u);
    expect(note).toContain(
      "Saved cover letter is automatically used if this application asks for one.",
    );
  });

  it("says why no draft was written, in AI access words when the AI account refused", async () => {
    draftJobCoverLetter.mockResolvedValueOnce({
      drafted: false,
      reason: AI_ACCESS_MESSAGES.authentication,
    });
    show();
    const region = section();
    fireEvent.click(
      await within(region).findByRole("button", { name: "Write draft" }),
    );
    expect((await within(region).findByRole("alert")).textContent).toBe(
      "The AI service didn’t accept your API key.",
    );

    draftJobCoverLetter.mockResolvedValueOnce({
      drafted: false,
      reason:
        "Add an approved profile summary, experience, project, proof, or skill before generating a document.",
    });
    fireEvent.click(within(region).getByRole("button", { name: "Write draft" }));
    await waitFor(() =>
      expect(within(region).getByRole("alert").textContent).toMatch(
        /^Add an approved profile summary/u,
      ),
    );
    draftJobCoverLetter.mockRejectedValueOnce(new Error("IPC closed"));
    fireEvent.click(within(region).getByRole("button", { name: "Write draft" }));
    await waitFor(() =>
      expect(within(region).getByRole("alert").textContent).toBe(
        "Job Finder couldn’t write the letter right now. Try again.",
      ),
    );
    expect(region.querySelector("[data-letter-text]")).toBeNull();
  });

  it("opens a blank editor for the person's own letter and saves it", async () => {
    show();
    const region = section();
    fireEvent.click(
      await within(region).findByRole("button", { name: "Write your own" }),
    );
    const box = within(region).getByRole("textbox", {
      name: "Cover letter text",
    });
    expect((box as HTMLTextAreaElement).value).toBe("");
    expect(
      within(region).getByRole<HTMLButtonElement>("button", {
        name: "Save letter",
      }).disabled,
    ).toBe(true);
    fireEvent.change(box, { target: { value: `  ${SAVED}\n` } });
    fireEvent.click(within(region).getByRole("button", { name: "Save letter" }));
    await waitFor(() =>
      expect(region.querySelector("[data-letter-text]")?.textContent).toBe(
        SAVED,
      ),
    );
    // The route trims; the renderer sends what the person typed.
    expect(saveJobCoverLetter).toHaveBeenCalledExactlyOnceWith({
      jobId: 1,
      text: `  ${SAVED}\n`,
    });
    expect(within(region).queryByRole("textbox")).toBeNull();
    expect(region.querySelector("[data-letter-note]")?.textContent).toMatch(
      /^Your letter, saved /u,
    );
    expect(
      (await screen.findAllByText("Cover letter saved for this job.")).length,
    ).toBeGreaterThan(0);
  });

  it("edits a saved letter, keeps the editor with the reason when the save is refused, and cancels back", async () => {
    getJobCoverLetter.mockResolvedValueOnce(letter(SAVED));
    show();
    const region = section();
    fireEvent.click(await within(region).findByRole("button", { name: "Edit" }));
    const box = within(region).getByRole("textbox", {
      name: "Cover letter text",
    });
    expect((box as HTMLTextAreaElement).value).toBe(SAVED);
    // Unchanged words are already the saved letter.
    expect(
      within(region).getByRole<HTMLButtonElement>("button", {
        name: "Save letter",
      }).disabled,
    ).toBe(true);
    saveJobCoverLetter.mockResolvedValueOnce({
      saved: false,
      reason: "This job is no longer saved.",
    });
    fireEvent.change(box, { target: { value: DRAFTED } });
    fireEvent.click(within(region).getByRole("button", { name: "Save letter" }));
    expect((await within(region).findByRole("alert")).textContent).toBe(
      "This job is no longer saved.",
    );
    expect(within(region).getByRole("textbox")).toBeTruthy();

    fireEvent.click(within(region).getByRole("button", { name: "Cancel" }));
    expect(within(region).queryByRole("textbox")).toBeNull();
    expect(region.querySelector("[data-letter-text]")?.textContent).toBe(SAVED);
    expect(within(region).queryByRole("alert")).toBeNull();
  });

  it("says the person's letter was kept when they saved it while the draft was written, and shows it", async () => {
    const kept =
      "You saved your own cover letter while the draft was being written, so your letter was kept and the draft was not saved.";
    getJobCoverLetter
      .mockResolvedValueOnce(letter(DRAFTED, { authorship: "system_grounded" }))
      .mockResolvedValueOnce(letter(SAVED, { revision: 2 }));
    draftJobCoverLetter.mockResolvedValueOnce({ drafted: false, reason: kept });
    show();
    const region = section();
    fireEvent.click(
      await within(region).findByRole("button", { name: "Regenerate draft" }),
    );
    expect((await within(region).findByRole("alert")).textContent).toBe(kept);
    await waitFor(() =>
      expect(region.querySelector("[data-letter-text]")?.textContent).toBe(
        SAVED,
      ),
    );
    expect(
      region.querySelector("[data-letter-note]")?.textContent ?? "",
    ).toMatch(/^Your letter, saved /u);
    expect(getJobCoverLetter).toHaveBeenCalledTimes(2);
  });

  it("regenerates a draft in place of the saved letter", async () => {
    getJobCoverLetter.mockResolvedValueOnce(letter(SAVED));
    show();
    const region = section();
    fireEvent.click(
      await within(region).findByRole("button", { name: "Regenerate draft" }),
    );
    await waitFor(() =>
      expect(region.querySelector("[data-letter-text]")?.textContent).toBe(
        DRAFTED,
      ),
    );
    expect(draftJobCoverLetter).toHaveBeenCalledExactlyOnceWith({ jobId: 1 });
  });

  it("copies the saved letter", async () => {
    getJobCoverLetter.mockResolvedValueOnce(letter(SAVED));
    show();
    const region = section();
    fireEvent.click(
      await within(region).findByRole("button", { name: "Copy letter" }),
    );
    expect(
      await within(region).findByRole("button", { name: "Copied" }),
    ).toBeTruthy();
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(SAVED);
  });

  it("downloads the saved letter as the same PDF Applications exports, named for the employer", async () => {
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      },
    );
    getJobCoverLetter.mockResolvedValueOnce(letter(SAVED));
    show();
    const region = section();
    fireEvent.click(
      await within(region).findByRole("button", { name: "Download PDF" }),
    );
    expect(downloads).toEqual(["northfield-health-cover-letter.pdf"]);
    expect(createObjectURL).toHaveBeenCalledOnce();
    const blob = createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe("application/pdf");
    expect(blob.size).toBe(buildCoverLetterPdfBytes(SAVED).byteLength);
  });
});

describe("switching jobs", () => {
  it("never shows a slow read of the last job on the job now open", async () => {
    const northfield = deferred<JobCoverLetterState>();
    getJobCoverLetter.mockImplementation(({ jobId }) =>
      jobId === NORTHFIELD.id ? northfield.promise : Promise.resolve(null),
    );
    const { showJob } = show(NORTHFIELD);
    showJob(ACORN);
    const region = section();
    expect(
      await within(region).findByRole("button", { name: "Write draft" }),
    ).toBeTruthy();
    northfield.resolve(letter(SAVED));
    await northfield.promise;
    expect(getJobCoverLetter).toHaveBeenCalledTimes(2);
    expect(getJobCoverLetter).toHaveBeenLastCalledWith({ jobId: ACORN.id });
    expect(region.querySelector("[data-letter-text]")).toBeNull();
    expect(within(region).queryByText("Saved")).toBeNull();
    expect(
      within(region).getByRole("button", { name: "Write draft" }),
    ).toBeTruthy();
    // Acorn's own read is what the toggle hears, never Northfield's late one.
    expect(savedChanges).toEqual([[ACORN.id, false]]);
  });

  it("keeps a draft that finishes after the switch with its own job", async () => {
    const drafting = deferred<DraftJobCoverLetterResult>();
    draftJobCoverLetter.mockReturnValueOnce(drafting.promise);
    const { showJob } = show(NORTHFIELD);
    fireEvent.click(
      await within(section()).findByRole("button", { name: "Write draft" }),
    );
    showJob(ACORN);
    const region = section();
    expect(
      await within(region).findByRole("button", { name: "Write draft" }),
    ).toBeTruthy();
    drafting.resolve({
      drafted: true,
      letter: letter(DRAFTED, { authorship: "system_grounded" }),
    });
    await drafting.promise;
    expect(region.querySelector("[data-letter-text]")).toBeNull();
    // Acorn's own controls are idle, not Northfield's pending draft.
    expect(
      within(region).getByRole("button", { name: "Write draft" }),
    ).toBeTruthy();
    expect(draftJobCoverLetter).toHaveBeenCalledExactlyOnceWith({
      jobId: NORTHFIELD.id,
    });
  });
});

describe("the Cover letter toggle beside Resume, Edit and Changes", () => {
  it("reads the saved letter while closed, so the toggle can mark it, and draws nothing in the pane", async () => {
    getJobCoverLetter.mockResolvedValueOnce(letter(SAVED));
    const { container, setOpen } = show(NORTHFIELD, false);
    await waitFor(() => expect(savedChanges).toEqual([[NORTHFIELD.id, true]]));
    expect(container.querySelector("[data-shortlisted-cover-letter]")).toBeNull();
    // Opened, the same read shows at once: no second read, no flash.
    setOpen(true);
    expect(section().querySelector("[data-letter-text]")?.textContent).toBe(
      SAVED,
    );
    expect(getJobCoverLetter).toHaveBeenCalledOnce();
  });

  it("tells the toggle as soon as a written draft is saved", async () => {
    show();
    fireEvent.click(
      await within(section()).findByRole("button", { name: "Write draft" }),
    );
    await waitFor(() =>
      expect(savedChanges).toEqual([
        [NORTHFIELD.id, false],
        [NORTHFIELD.id, true],
      ]),
    );
  });

  it("is a pressed toggle with a saved dot and a spoken 'saved'", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <CoverLetterToggle onToggle={onToggle} open={false} saved={false} />,
    );
    const toggle = screen.getByRole("button", { name: "Cover letter" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.querySelector("[data-cover-letter-dot]")).toBeNull();
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<CoverLetterToggle onToggle={onToggle} open saved />);
    const pressed = screen.getByRole("button", { name: /^Cover letter,? ?saved$/u });
    expect(pressed.getAttribute("aria-pressed")).toBe("true");
    expect(pressed.querySelector("[data-cover-letter-dot]")).toBeTruthy();
  });
});

describe("the downloaded file's name", () => {
  it("says it is a cover letter and who it is for", () => {
    expect(jobCoverLetterFileName(NORTHFIELD)).toBe(
      "northfield-health-cover-letter.pdf",
    );
    expect(jobCoverLetterFileName({ ...ACORN, company: "  ...  " })).toBe(
      "job-cover-letter.pdf",
    );
  });
});
