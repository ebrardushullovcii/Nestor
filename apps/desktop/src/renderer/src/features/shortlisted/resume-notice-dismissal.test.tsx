// @vitest-environment jsdom

import type {
  FoundJob,
  JobListQueryInput,
  ResumeCommandInput,
  ResumeCommandName,
} from "@nestor/contracts";
import {
  createPreferencesStore,
  createResumeStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createResumeCommandReads } from "@nestor/job-finder/resumes";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import { resetResumeNoticeDismissals } from "./resume-notice-dismissal";
import { ShortlistedScreen } from "./shortlisted-screen";

let store: JobStore;
let resumeRun: ReturnType<typeof vi.fn>;

function job(n: number): FoundJob {
  return {
    title: `Staff Engineer ${n}`,
    company: `Northstar ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Lead platform architecture for Northstar ${n}.`,
  };
}

beforeEach(() => {
  store = openJobStore(":memory:");
  const preferences = createPreferencesStore(store);
  const reads = createResumeCommandReads(store, () => []);
  resumeRun = vi.fn(
    <K extends ResumeCommandName>(name: K, input: ResumeCommandInput<K>) => {
      if (name === "list_shortlisted")
        return Promise.resolve(reads.list(input as JobListQueryInput));
      if (name === "get_resume")
        return Promise.resolve(reads.get((input as { jobId: number }).jobId));
      return Promise.resolve(null);
    },
  );
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
        run: (name: string, input?: { id?: number }) => {
          if (name === "get_job")
            return Promise.resolve(store.getJob(input!.id!));
          if (name === "get_settings")
            return Promise.resolve(preferences.settings.read());
          if (name === "get_profile_goals")
            return Promise.resolve({ tailoringMode: "balanced" });
          if (name === "count_jobs")
            return Promise.resolve({
              total: store.countJobs(
                input as Parameters<JobStore["countJobs"]>[0],
              ),
            });
          return Promise.resolve(null);
        },
      },
      resumes: {
        run: resumeRun,
        preview: () =>
          Promise.resolve({ html: "<div>Resume preview</div>", pageCount: 1 }),
        exportPdf: () => Promise.resolve({ outputPath: null }),
        exportDocx: () => Promise.resolve({ outputPath: null }),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  store.close();
  resetResumeNoticeDismissals();
});

function renderShortlisted() {
  return render(
    <MemoryRouter initialEntries={["/job-finder/shortlisted"]}>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
}

it("closes a resume pane problem notice with its ×, keeps it closed, and shows a new problem again", async () => {
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2)],
  });
  store.setStage(added, "shortlisted");
  const [failedId] = added as [number, number];
  const resumes = createResumeStore(store);
  resumes.failWriting(
    failedId,
    "The resume could not be written: Writer returned invalid JSON.",
    resumes.startWritingLease(failedId, "tailored")!,
    { failure: { stage: "write", kind: "generation" } },
  );

  renderShortlisted();
  fireEvent.click(
    await screen.findByRole("button", { name: /^Staff Engineer 1,/ }),
  );
  expect(await screen.findByText("Resume generation failed")).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss resume problem notice" }),
  );
  expect(screen.queryByText("Resume generation failed")).toBeNull();
  expect(screen.queryByText(/Writer returned invalid JSON/)).toBeNull();

  // Another job and back, or the screen opened again: still closed.
  fireEvent.click(screen.getByRole("button", { name: /^Staff Engineer 2,/ }));
  fireEvent.click(screen.getByRole("button", { name: /^Staff Engineer 1,/ }));
  expect(await screen.findByRole("button", { name: /^Staff Engineer 1,/ })).toBeTruthy();
  expect(screen.queryByText(/Writer returned invalid JSON/)).toBeNull();
  cleanup();
  resumeRun.mockClear();
  renderShortlisted();
  fireEvent.click(
    await screen.findByRole("button", { name: /^Staff Engineer 1,/ }),
  );
  // Its resume has been read and drawn, with the notice still closed.
  await waitFor(() =>
    expect(resumeRun).toHaveBeenCalledWith("get_resume", { jobId: failedId }),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.queryByText(/Writer returned invalid JSON/)).toBeNull();

  // The next failure is a new notice: closing the first never hides it.
  cleanup();
  expect(resumes.requeueFailed(failedId)).toBe(true);
  resumes.failWriting(
    failedId,
    "The resume could not be written: Writer stopped mid-page.",
    resumes.startWritingLease(failedId, "tailored")!,
    { failure: { stage: "write", kind: "generation" } },
  );
  renderShortlisted();
  fireEvent.click(
    await screen.findByRole("button", { name: /^Staff Engineer 1,/ }),
  );
  expect(await screen.findByText(/Writer stopped mid-page/)).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Dismiss resume problem notice" }),
  ).toBeTruthy();
});
