// @vitest-environment jsdom

import type {
  FoundJob,
  JobListQueryInput,
  ResumeChangeResult,
  ResumeCommandInput,
  ResumeCommandName,
  ResumeCommandOutputs,
} from "@nestor/contracts";
import {
  createResumeStore,
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createApplicationStore } from "@nestor/db/applications";
import { createResumeCommandReads } from "@nestor/job-finder/resumes";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/lib/kept-route-visibility";
import { ShortlistedScreen } from "./shortlisted-screen";

let store: JobStore;
let ids: number[];
let unreadableId: number | null;
let approve: Mock<(id: number) => Promise<ResumeChangeResult>>;

beforeEach(() => {
  store = openJobStore(":memory:");
  unreadableId = null;
  const jobs: FoundJob[] = Array.from({ length: 120 }, (_, n) => ({
    title: `Designer ${n + 1}`,
    company: "Synthetic Co",
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Synthetic board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Synthetic listing",
  }));
  ids = store.saveFoundJobs({ searchId: null, jobs }).ids;
  store.setStage(ids, "shortlisted");
  const resumes = createResumeStore(store);
  for (const id of ids) {
    resumes.startWriting(id, "original");
    resumes.finishWriting(id, null);
  }
  const reads = createResumeCommandReads(store, () => []);
  approve = vi.fn((id: number) => Promise.resolve(resumes.approve(id, null)));
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
        run: (name: string) =>
          Promise.resolve(name === "stage_counts" ? store.stageCounts() : null),
      },
      resumes: {
        run: (name: string, input: JobListQueryInput & { jobId: number }) => {
          if (name === "list_shortlisted")
            return Promise.resolve(reads.list(input));
          if (name === "approve_resume") return approve(input.jobId);
          if (name === "get_resume" && input.jobId === unreadableId)
            return Promise.reject(new Error("Temporary draft read failure"));
          return Promise.resolve(reads.get(input.jobId));
        },
        preview: vi.fn(() => new Promise(() => undefined)),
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
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("nestor.list.reviewQueue.v1");
  store.close();
  vi.unstubAllGlobals();
});

function show() {
  const visibility = createKeptRouteVisibility(false);
  render(
    <MemoryRouter>
      <Link to="?tab=approved">Open approved from Home</Link>
      <KeptRouteVisibilityContext.Provider value={visibility}>
        <ToastProvider>
          <ShortlistedScreen />
        </ToastProvider>
      </KeptRouteVisibilityContext.Provider>
    </MemoryRouter>,
  );
  return visibility;
}

it("approves every selected resume across pages, with an excluded job kept", async () => {
  show();
  const list = await screen.findByRole("region", { name: "Resumes to review" });
  fireEvent.click(await within(list).findByRole("button", { name: "Select" }));
  fireEvent.click(
    within(list).getByRole("checkbox", { name: "Select all 50 shown jobs" }),
  );
  fireEvent.click(
    within(list).getByRole("button", { name: "Select all 120 matching" }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Select Designer 120" }),
  );
  expect(within(list).getByText("119 selected")).toBeTruthy();
  fireEvent.click(
    within(list).getByRole("button", { name: "Approve 119 selected" }),
  );
  await waitFor(() => expect(store.stageCounts().resume).toBe(119));
  expect(store.getJob(ids.at(-1)!)?.stage).toBe("shortlisted");
});

it("refreshes the tab counts when a list read races the approval reply", async () => {
  show();
  await screen.findByRole("heading", { name: "Designer 120" });
  const read = window.nestor.resumes.run.bind(window.nestor.resumes);
  let started!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const delayed = async <K extends ResumeCommandName>(
    name: K,
    input: ResumeCommandInput<K>,
  ): Promise<ResumeCommandOutputs[K]> => {
    const result = await read(name, input);
    if (name === "list_shortlisted") {
      started();
      await pending;
    }
    return result;
  };
  vi.spyOn(window.nestor.resumes, "run").mockImplementation(delayed);
  approve.mockImplementationOnce(async (id) => {
    const result = createResumeStore(store).approve(id, null);
    // The change notification reached the renderer before the IPC reply.
    await reading;
    return result;
  });
  fireEvent.click(screen.getByRole("button", { name: "Approve Original" }));
  await screen.findByRole("heading", { name: "Designer 119" });
  release();
  await screen.findByRole("button", { name: "Approved 1" });
  expect(screen.getByRole("button", { name: "To review 119" })).toBeTruthy();
});

it("continues past a PDF failure and retries only the failed selection", async () => {
  approve.mockRejectedValueOnce(new Error("Could not write PDF"));
  show();
  const list = await screen.findByRole("region", { name: "Resumes to review" });
  fireEvent.click(await within(list).findByRole("button", { name: "Select" }));
  fireEvent.click(
    within(list).getByRole("checkbox", { name: "Select all 50 shown jobs" }),
  );
  fireEvent.click(
    within(list).getByRole("button", { name: "Select all 120 matching" }),
  );
  fireEvent.click(
    within(list).getByRole("button", { name: "Approve 120 selected" }),
  );
  await waitFor(() => expect(store.stageCounts().resume).toBe(119));
  expect(await screen.findByText(/Could not write PDF/)).toBeTruthy();
  expect(screen.getByText(/Approved 119 resumes.*1 failed/)).toBeTruthy();
  fireEvent.click(
    within(list).getByRole("button", { name: "Approve 1 selected" }),
  );
  await waitFor(() => expect(store.stageCounts().resume).toBe(120));
  expect(approve).toHaveBeenCalledTimes(121);
  expect(approve.mock.calls[120]).toEqual(approve.mock.calls[0]);
});

it("keeps a failed read and a failed approval selected while approving the other checked jobs", async () => {
  show();
  const list = await screen.findByRole("region", { name: "Resumes to review" });
  fireEvent.click(await within(list).findByRole("button", { name: "Select" }));
  for (const n of [118, 117, 116]) {
    fireEvent.click(
      screen.getByRole("checkbox", { name: `Select Designer ${n}` }),
    );
  }
  unreadableId = ids[117]!;
  approve.mockRejectedValueOnce(new Error("PDF write failed"));
  fireEvent.click(
    within(list).getByRole("button", { name: "Approve 3 selected" }),
  );
  await screen.findByText(/Approved 1 resume.*2 failed/);
  expect(
    screen.getByText(/Designer 118.*Temporary draft read failure/),
  ).toBeTruthy();
  expect(store.stageCounts().resume).toBe(1);
  unreadableId = null;
  fireEvent.click(
    within(list).getByRole("button", { name: "Approve 2 selected" }),
  );
  await waitFor(() => expect(store.stageCounts().resume).toBe(3));
  expect(approve).toHaveBeenCalledTimes(4);
});

it("honors Home's Approved link after Shortlisted is already mounted, including repeated visits", async () => {
  approveOriginalResumesForTests(store, ids.slice(0, 2));
  show();
  await screen.findByRole("region", { name: "Resumes to review" });
  fireEvent.click(
    screen.getByRole("link", { name: "Open approved from Home" }),
  );
  await screen.findByRole("region", { name: "Approved resumes" });
  fireEvent.click(screen.getByRole("button", { name: "To review 118" }));
  await screen.findByRole("region", { name: "Resumes to review" });
  fireEvent.click(
    screen.getByRole("link", { name: "Open approved from Home" }),
  );
  await screen.findByRole("region", { name: "Approved resumes" });
});

it("does not approve a hidden kept screen's resume on Ctrl+Enter", async () => {
  const visibility = show();
  await screen.findByRole("heading", { name: "Designer 120" });
  visibility.setHidden(true);
  fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
  // Let an async approval finish if the hidden screen incorrectly started one.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(approve).not.toHaveBeenCalled();
  expect(store.stageCounts().resume).toBe(0);
});

it("does not approve when another control has handled Ctrl+Enter", async () => {
  show();
  await screen.findByRole("heading", { name: "Designer 120" });
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    ctrlKey: true,
    cancelable: true,
  });
  event.preventDefault();
  window.dispatchEvent(event);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(approve).not.toHaveBeenCalled();
});

it("shows an approved job's running application instead of offering Apply again", async () => {
  approveOriginalResumesForTests(store, ids.slice(0, 2));
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: [ids[0]!] } });
  const running = applications.claimNext()!;
  show();
  fireEvent.click(
    screen.getByRole("link", { name: "Open approved from Home" }),
  );
  const list = await screen.findByRole("region", { name: "Approved resumes" });
  const row = await within(list).findByRole("button", { name: /Designer 1\b/ });
  expect(row.textContent).toContain("Applying…");
  fireEvent.click(row);
  await screen.findByRole("heading", { name: "Designer 1" });
  expect(
    screen.getByRole("button", { name: "Open in Applications" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  act(() => {
    applications.finishPreparation({
      id: running.id,
      attempt: running.attempt,
      state: "ready",
    });
  });
  await waitFor(() => expect(row.textContent).toContain("Ready to send"));
  expect(
    await screen.findByRole("button", { name: "Review and send" }),
  ).toBeTruthy();
});
