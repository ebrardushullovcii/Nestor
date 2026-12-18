// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { NeedsYouTask, NeedsYouTriage } from "@nestor/contracts";
import { ToastProvider } from "@renderer/components/ui/toast";
import { TriageWorkbench } from "./triage-workbench";
import { UNDO_MS } from "./use-triage";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const role = {
  id: 11,
  jobId: 22,
  company: "Example",
  title: "Engineer",
  location: "Remote",
};
const otherRole = { ...role, id: 12, jobId: 23, company: "Second employer" };
const questions = Array.from(
  { length: 6 },
  (_, index): NeedsYouTask => ({
    id: index + 1,
    key: String(index + 1),
    kind: "question",
    scope: { siteOrigin: "", country: "" },
    prompt: `Available on day ${index + 1}?`,
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: index === 3 ? "employer" : "global",
    openedAt: "2026-12-10T12:00:00.000Z",
    blockedUrl: null,
  }),
);

function inbox(open: NeedsYouTask[]): NeedsYouTriage {
  const otherSteps = (task: NeedsYouTask) =>
    open.filter((other) => other !== task && other.id !== 1);
  const shared = (task: NeedsYouTask) => ({
    applications: [task.id === 1 ? otherRole : role],
    companies: [task.id === 1 ? otherRole.company : role.company],
    closed: false,
    waiting: 1,
    alsoWaiting:
      task.id !== 1 && otherSteps(task).length
        ? [
            {
              applicationId: role.id,
              items: otherSteps(task),
            },
          ]
        : [],
  });
  return {
    answerOnce: open
      .filter((task) => task.answerScope === "global")
      .map((lead) => ({
        ...shared(lead),
        lead,
        key: lead.key,
        taskIds: [lead.id],
        unlocks: Number(lead.id === 1 || open.length === 1),
        suggestedScope: "global",
        oldestOpenedAt: lead.openedAt,
      })),
    writeUpload: open
      .filter((task) => task.answerScope === "employer")
      .map((task) => ({
        ...shared(task),
        task,
        bucket: "write_upload",
        antiBot: false,
      })),
    parked: [],
    onPage: [],
    total: open.length,
  };
}

async function saveAnswers() {
  vi.useFakeTimers();
  const triage = vi.fn((command: string, input: { taskIds: number[] }) => {
    if (command === "undo_needs_you_bulk")
      return Promise.resolve({ changed: 1, skipped: 0 });
    const id = input.taskIds[0]!;
    return Promise.resolve({
      undoId: 100 + id,
      queued: Number(id === 1 || id === questions.length),
      resolved: 1,
      leftOpen: [],
      savedToProfile: false,
      rechecking: 0,
    });
  });
  const recipients = [role, otherRole];
  vi.stubGlobal("nestor", {
    needsYou: { triage },
    jobs: { onChange: () => () => undefined },
    jobFinder: {
      applicationsForJobs: () =>
        Promise.resolve(
          recipients.map((row) => ({
            ...row,
            state: "submitted",
            submittedAt: "2026-12-10T12:01:00.000Z",
          })),
        ),
    },
  });
  const view = (open: NeedsYouTask[]) => (
    <MemoryRouter>
      <ToastProvider>
        <TriageWorkbench
          triage={inbox(open)}
          setTriage={vi.fn()}
          refresh={() => Promise.resolve()}
          followUp={{
            recipients: open.length ? [] : recipients,
            setRecipients: vi.fn(),
            dismiss: vi.fn(),
          }}
        />
      </ToastProvider>
    </MemoryRouter>
  );
  const { rerender } = render(view(questions));
  for (const task of questions) {
    const card = screen.getByRole("article", { name: task.prompt });
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    rerender(view(questions.slice(task.id)));
    await act(() => vi.advanceTimersByTimeAsync(1400));
  }
  expect(triage).toHaveBeenCalledTimes(questions.length);
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  expect(screen.getAllByText("Application submitted")).toHaveLength(2);
  return triage;
}

function visibleToast() {
  return screen
    .getByRole("region", { name: "Notifications" })
    .querySelector<HTMLElement>("[data-toast]:not(.hidden)")!;
}

it("doesn't replay old requests for more answers after the last save", async () => {
  await saveAnswers();
  expect(visibleToast().textContent).toContain("1 application queued.");
  // After 25 seconds the two newest notifications have expired.
  for (const elapsed of [UNDO_MS, UNDO_MS, 5000])
    await act(() => vi.advanceTimersByTime(elapsed));
  expect(visibleToast().textContent).not.toContain(
    "still needs another answer",
  );
  expect(visibleToast().textContent).toContain(questions[3]!.prompt);
  expect(visibleToast().textContent).toContain(role.company);
  await act(() => vi.advanceTimersByTime(UNDO_MS));
  expect(visibleToast().textContent).toContain(questions[2]!.prompt);
  expect(visibleToast().textContent).not.toContain(
    "still needs another answer",
  );
});

it("keeps a named Undo for each save in a burst, including the oldest", async () => {
  const triage = await saveAnswers();
  for (const task of [...questions].reverse()) {
    const toast = visibleToast();
    expect(toast.textContent).toContain(task.prompt);
    await act(async () => {
      fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", {
      undoId: 100 + task.id,
    });
    expect(visibleToast().textContent).toContain("Undone.");
    fireEvent.click(
      within(visibleToast()).getByRole("button", { name: "Dismiss" }),
    );
  }
});

it("renders a per-source captcha verification step honestly in the Workbench and opens/rechecks via existing source flow", async () => {
  const needsRun = vi.fn(() => Promise.resolve(true));
  const jobsRun = vi.fn((name: string) =>
    Promise.resolve(
      name === "retry_source"
        ? { search: { id: "search_9", state: "running" }, sources: [] }
        : { rows: [], nextCursor: null, total: 0 },
    ),
  );
  vi.stubGlobal("nestor", {
    needsYou: { run: needsRun, triage: vi.fn() },
    jobs: {
      run: jobsRun,
      onChange: () => () => undefined,
      onSearchStatus: () => () => undefined,
    },
    browser: {
      getState: () => Promise.resolve({ revision: 1, tabs: [] }),
      onStateChanged: () => () => undefined,
    },
  });

  const captchaTask: NeedsYouTask = {
    id: 501,
    key: "source-access:42",
    kind: "captcha",
    scope: { siteOrigin: "https://protected.example.test", country: "" },
    prompt: "Protected Board: Finish the Cloudflare security check.",
    input: "text",
    options: [],
    openedAt: "2026-12-16T10:00:00.000Z",
    blockedUrl: null,
    source: {
      id: 42,
      label: "Protected Board",
      url: "https://protected.example.test/jobs",
    },
  };
  const triage: NeedsYouTriage = {
    answerOnce: [],
    writeUpload: [],
    parked: [],
    onPage: [
      {
        key: "site:protected.example.test",
        label: "protected.example.test",
        waiting: 0,
        items: [
          {
            task: captchaTask,
            bucket: "on_page",
            waiting: 0,
            companies: [],
            applications: [],
            closed: false,
            antiBot: true,
          },
        ],
      },
    ],
    total: 1,
  };

  render(
    <MemoryRouter>
      <ToastProvider>
        <TriageWorkbench
          triage={triage}
          setTriage={vi.fn()}
          refresh={() => Promise.resolve()}
          followUp={{
            recipients: [],
            setRecipients: vi.fn(),
            dismiss: vi.fn(),
          }}
        />
      </ToastProvider>
    </MemoryRouter>,
  );

  const card = screen.getByRole("article", { name: "Verify Protected Board" });
  expect(within(card).queryByText(/sign in/i)).toBeNull();
  expect(
    screen.getByRole("button", { name: "Site checks 1" }),
  ).toBeTruthy();

  fireEvent.click(within(card).getByRole("button", { name: "Open page" }));
  expect(needsRun).toHaveBeenCalledWith("open_need", { id: 501 });

  const retry = within(card).getByRole("button", { name: "Check again" });
  await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
  fireEvent.click(retry);
  expect(jobsRun).toHaveBeenCalledWith("retry_source", { id: 42 });
});

it.each([
  {
    kept: 1,
    expected:
      "Nothing skipped. 1 application was left as it is: running or checking in the background, waiting for a sent form's proof, or closed.",
  },
  {
    kept: 2,
    expected:
      "Nothing skipped. 2 applications were left as they are: running or checking in the background, waiting for a sent form's proof, or closed.",
  },
])(
  "uses singular/plural grammar and explains background checks when skip leaves $kept application(s) untouched",
  async ({ kept, expected }) => {
    const triage = vi.fn(() =>
      Promise.resolve({ skipped: 0, closedItems: 0, kept, undoId: null }),
    );
    vi.stubGlobal("nestor", {
      needsYou: { triage },
      jobs: { onChange: () => () => undefined },
    });
    render(
      <MemoryRouter>
        <ToastProvider>
          <TriageWorkbench
            triage={inbox([questions[0]!])}
            setTriage={vi.fn()}
            refresh={() => Promise.resolve()}
            followUp={{
              recipients: [],
              setRecipients: vi.fn(),
              dismiss: vi.fn(),
            }}
          />
        </ToastProvider>
      </MemoryRouter>,
    );
    const card = screen.getByRole("article", { name: questions[0]!.prompt });
    fireEvent.click(within(card).getByRole("button", { name: "Skip job" }));
    await waitFor(() => {
      expect(visibleToast().textContent).toContain(expected);
    });
  },
);
