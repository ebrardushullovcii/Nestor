// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AiBehaviorPreferenceSchema,
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
  eligibilityConflictConfirmKey,
  type ApplicationDetails,
  type EmployerAnswer,
  type FoundJob,
} from "@nestor/contracts";
import {
  createApplicationStore,
  type ApplicationStore,
} from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { ToastProvider } from "@renderer/components/ui/toast";
import { createNeedsYouCommandRunner } from "@nestor/job-finder/applications";
import { createTrackerCommandRunner } from "../../../../main/services/tracker-commands";
import { NeedsYouScreen } from "./needs-you-screen";
import { ProfileAnswersTab } from "./profile-answers-tab";
import { employerAnswerHistory } from "./employer-answers";
import { formatDate } from "@renderer/features/job-finder/lib/format-date";
import { createNeedsYouTriageRunner } from "../../../../main/routes/needs-you-triage";
import { SourceNeedPane } from "./source-need-pane";
import { workThrough } from "./work-through";
import { itemDetailsRoute } from "./triage-format";
import { CARD_SETTLE_MS } from "./triage-workbench";
import { useNeedsYouCount } from "./use-needs-you-count";
import {
  createJobSitesStore,
  createPreferencesStore,
  createProfileStore,
  createSourceAccessStore,
} from "@nestor/db/job-store";
import { waitForDisplayedDestination } from "../job-finder/assistant/navigation-display";

it("opens a site through its Needs you item and checks it again without dismissing it", async () => {
  const open = vi.fn(() => Promise.resolve(true));
  const run = vi.fn((name: string) =>
    Promise.resolve(
      name === "retry_source"
        ? { search: { id: "search_1", state: "running" }, sources: [] }
        : { rows: [], nextCursor: null, total: 0 },
    ),
  );
  Object.assign(window.nestor, {
    needsYou: { run: open },
    jobs: {
      run,
      onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
        jobs.onChange(listener),
      onSearchStatus: () => () => undefined,
    },
  });
  render(
    <SourceNeedPane
      check={undefined}
      host="jobs.example.test"
      site={{
        id: 7,
        kind: "site",
        label: "Example board",
        taskIds: [7],
        sources: [{ id: 900, url: "https://jobs.example.test/sign-in" }],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open to sign in" }));
  expect(open).toHaveBeenCalledWith("open_need", { id: 7 });
  fireEvent.click(
    screen.getByRole("button", { name: "I've signed in, check it" }),
  );
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("retry_source", { id: 900 }),
  );
  expect(
    screen.getByRole("heading", { name: "Sign in to Example board" }),
  ).toBeTruthy();
  expect(
    screen.getByText(/This item closes when the site is readable/),
  ).toBeTruthy();
});

it("renders honest verification labels for a captcha source task and opens/rechecks through the existing source flow", async () => {
  const open = vi.fn(() => Promise.resolve(true));
  const run = vi.fn((name: string) =>
    Promise.resolve(
      name === "retry_source"
        ? { search: { id: "search_2", state: "running" }, sources: [] }
        : { rows: [], nextCursor: null, total: 0 },
    ),
  );
  Object.assign(window.nestor, {
    needsYou: { run: open },
    jobs: {
      run,
      onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
        jobs.onChange(listener),
      onSearchStatus: () => () => undefined,
    },
  });
  render(
    <SourceNeedPane
      check={undefined}
      host="protected.example.test"
      prompt="Protected board: Cloudflare check remained open."
      site={{
        id: 8,
        kind: "site",
        siteKind: "captcha",
        label: "Protected board",
        taskIds: [8],
        sources: [{ id: 901, url: "https://protected.example.test/jobs" }],
      }}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "Verify Protected board" }),
  ).toBeTruthy();
  expect(screen.queryByText(/sign in/i)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open to verify" }));
  expect(open).toHaveBeenCalledWith("open_need", { id: 8 });
  fireEvent.click(
    screen.getByRole("button", { name: "I've finished the check, retry" }),
  );
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("retry_source", { id: 901 }),
  );
});

let jobs: JobStore;
let applications: ApplicationStore;
let claimed: NonNullable<ReturnType<ApplicationStore["claimNext"]>>[];
function claimJobs(count: number, company?: string) {
  const { added } = jobs.saveFoundJobs({
    searchId: null,
    jobs: Array.from(
      { length: count },
      (_, i): FoundJob => ({
        title: `Engineer ${i}`,
        company: company ?? `Employer ${i}`,
        location: "Remote",
        workModes: ["remote"],
        url: `https://jobs.example.test/${company ? company + "/" : ""}${i}`,
        applyUrl: null,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: `${company ?? ""}${i}`,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic job",
      }),
    ),
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  return added.map(() => applications.claimNext()!);
}
beforeEach(() => {
  jobs = openJobStore(":memory:");
  applications = createApplicationStore(jobs);
  claimed = claimJobs(3);
  const run = createNeedsYouCommandRunner(() => applications, {
    retry: () => Promise.resolve(),
    open: () => Promise.resolve(true),
    check: () => Promise.resolve(false),
  });
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          jobs.onChange(listener),
      },
      needsYou: { run },
    },
  });
  useWorkbench();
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
  workThrough.reset();
  jobs.close();
  vi.unstubAllGlobals();
});
function ask(
  index: number,
  key = "notice",
  prompt = "What is your notice period?",
  input: "text" | "boolean" | "file" = "text",
) {
  const row = claimed[index]!;
  const result = applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: key,
    key,
    scope: {},
    prompt,
    kind: "question",
    input,
    options: [],
  });
  if (result.status !== "needs_you") throw new Error("Missing question");
  return result.task;
}
function show(route = "/job-finder/actions?view=list", nextRoute?: string) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <ToastProvider>
        {nextRoute ? <Link to={nextRoute}>Test navigation request</Link> : null}
        <main>
          <NeedsYouScreen />
        </main>
      </ToastProvider>
    </MemoryRouter>,
  );
}

const SAVED_ROUTE = `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify({ tab: "saved" }))}`;

function savedAnswer(index: number) {
  return applications.needsYou.remember({
    key: `window-${index}`,
    prompt: `Window question ${index}?`,
    answer: `Synthetic answer ${index}`,
    input: "text",
    options: [],
    scope: {},
  });
}

it("keeps an unchecked answer when a new answer pushes it past the 50-row window, then forgets only the rest", async () => {
  const kept = savedAnswer(0);
  for (let index = 1; index < 50; index += 1) savedAnswer(index);
  const before = applications.needsYou.savedAnswer(kept.id);
  show(
    `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify({ tab: "saved" }))}`,
  );
  const checkbox = await screen.findByRole("checkbox", {
    name: `Select ${kept.prompt}`,
  });
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Select all 50 answers" }),
  );
  fireEvent.click(checkbox);
  await screen.findByText("49 selected");
  act(() => {
    savedAnswer(50);
  });
  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: `Select ${kept.prompt}` }),
    ).toBeNull(),
  );
  await screen.findByText("50 selected");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /^Forget \d+ selected/ }),
    ).toHaveProperty("disabled", false),
  );
  expect(
    JSON.parse(
      document
        .querySelector("[data-needs-list-state]")!
        .getAttribute("data-needs-list-state")!,
    ),
  ).toMatchObject({ all: true, selectedIds: [kept.id] });
  fireEvent.click(screen.getByRole("button", { name: /^Forget \d+ selected/ }));
  await waitFor(() =>
    expect(applications.needsYou.listAnswers().total).toBe(1),
  );
  expect(applications.needsYou.savedAnswer(kept.id)).toEqual(before);
});

it("keeps a real explicit selection outside the loaded window and forgets that exact answer", async () => {
  const chosen = savedAnswer(0);
  for (let index = 1; index < 255; index += 1) savedAnswer(index);
  const view = { tab: "saved", selectedIds: [chosen.id] };
  const route = `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify(view))}`;
  show(route);
  await screen.findByText("1 selected");
  expect(
    screen.queryByRole("checkbox", { name: `Select ${chosen.prompt}` }),
  ).toBeNull();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /^Forget \d+ selected/ }),
    ).toHaveProperty("disabled", false),
  );
  expect(
    await waitForDisplayedDestination(route, () => route, 0),
  ).toMatchObject({ status: "displayed" });
  fireEvent.click(screen.getByRole("button", { name: /^Forget \d+ selected/ }));
  await waitFor(() =>
    expect(applications.needsYou.savedAnswer(chosen.id)).toBeNull(),
  );
  expect(applications.needsYou.listAnswers().total).toBe(254);
});

it.each(["missing", "other tab", "outside filter"])(
  "does not confirm a selected ID that is %s",
  async (kind) => {
    const first = ask(0);
    let invalid = 999;
    if (kind === "outside filter")
      invalid = ask(
        1,
        "interviews",
        "When are you available for interviews?",
      ).id;
    if (kind === "other tab") {
      for (const key of ["format", "travel"])
        applications.needsYou.remember({
          key,
          prompt: `Saved ${key}?`,
          answer: "Yes",
          input: "text",
          options: [],
          scope: { country: "", siteOrigin: "" },
        });
      invalid = applications.needsYou
        .listAnswers()
        .rows.find((row) => row.id !== first.id)!.id;
    }
    const view = { tab: "tasks", text: "notice", selectedIds: [invalid] };
    const route = `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify(view))}`;
    show(route);
    const checkbox = await screen.findByRole("checkbox", {
      name: `Select ${first.prompt}`,
    });
    await waitFor(() =>
      expect(checkbox.getAttribute("aria-checked")).toBe("false"),
    );
    const state = JSON.parse(
      document
        .querySelector("[data-needs-list-state]")!
        .getAttribute("data-needs-list-state")!,
    ) as { selectedIds: number[] };
    expect(state.selectedIds).toEqual([]);
    expect(screen.queryByText("1 selected")).toBeNull();
    expect(
      await waitForDisplayedDestination(route, () => route, 0),
    ).toMatchObject({ status: "blocked" });
  },
);

it("does not subtract a stale exception from Select all or acknowledge it", async () => {
  const task = ask(0);
  const view = { tab: "tasks", all: true, selectedIds: [999] };
  const route = `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify(view))}`;
  show(route);
  await waitFor(() =>
    expect(
      screen
        .getByRole("checkbox", { name: `Select ${task.prompt}` })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(screen.getByText("1 selected")).toBeTruthy();
  expect(
    await waitForDisplayedDestination(route, () => route, 0),
  ).toMatchObject({ status: "blocked" });
});

it.each(["tasks", "saved"] as const)(
  "blocks a stale %s focus and returns to the normal first item",
  async (tab) => {
    const task = ask(0);
    if (tab === "saved")
      applications.needsYou.answer({
        id: task.id,
        answer: "Four weeks",
        remember: true,
      });
    const route = `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify({ tab, focusId: 999 }))}`;
    show(route);
    await screen.findByRole("textbox", { name: task.prompt });
    await waitFor(() =>
      expect(
        document
          .querySelector("[data-needs-detail-id]")
          ?.getAttribute("data-needs-detail-id"),
      ).not.toBe("999"),
    );
    expect(
      screen.queryByText("This item is no longer waiting for you."),
    ).toBeNull();
    expect(screen.queryByText("This answer has been forgotten.")).toBeNull();
    expect(
      await waitForDisplayedDestination(route, () => route, 0),
    ).toMatchObject({ status: "blocked" });
  },
);

it("opens and selects the requested filtered question instead of the first task", async () => {
  ask(0);
  const question = ask(
    1,
    "availability",
    "When are you available for interviews?",
  );
  const view = {
    tab: "tasks",
    kind: "question",
    text: "interviews",
    focusId: question.id,
    selectedIds: [question.id],
  };
  show(`/job-finder/actions?needs=${encodeURIComponent(JSON.stringify(view))}`);
  await screen.findByRole("textbox", { name: question.prompt });
  await waitFor(() =>
    expect(
      screen
        .getByRole("checkbox", { name: `Select ${question.prompt}` })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(
    screen.queryByRole("button", { name: /^What is your notice/ }),
  ).toBeNull();
});

it("loads a focused question outside the first page without treating it as a saved answer", async () => {
  ask(0);
  const question = ask(
    1,
    "availability",
    "When are you available for interviews?",
  );
  show(
    `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify({ tab: "tasks", text: "notice", focusId: question.id }))}`,
  );
  await screen.findByRole("textbox", { name: question.prompt });
  expect(
    screen.getByRole("searchbox", { name: "Filter Needs you" }),
  ).toHaveProperty("value", "notice");
  expect(screen.queryByRole("region", { name: "Saved answer" })).toBeNull();
});

it("opens Saved answers, applies its text filter and focuses the requested saved answer", async () => {
  const task = ask(0);
  applications.needsYou.answer({
    id: task.id,
    answer: "Four weeks",
    remember: true,
  });
  const answer = applications.needsYou.listAnswers().rows[0]!;
  show(
    `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify({ tab: "saved", text: "notice", focusId: answer.id, all: true, selectedIds: [] }))}`,
  );
  const pane = await screen.findByRole("region", { name: "Saved answer" });
  await within(pane).findByRole("textbox", { name: task.prompt });
  expect(
    screen
      .getByRole("button", { name: "Saved answers 1" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  await waitFor(() =>
    expect(
      screen
        .getByRole("checkbox", { name: `Select ${task.prompt}` })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
});

it("keeps unsaved typing when a new chat navigation requests another question", async () => {
  const first = ask(0);
  const second = ask(
    1,
    "availability",
    "When are you available for interviews?",
  );
  show(
    "/job-finder/actions?view=list",
    `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify({ text: "interviews", focusId: second.id }))}`,
  );
  const editor = await screen.findByRole("textbox", { name: first.prompt });
  fireEvent.change(editor, { target: { value: "My unsaved answer" } });
  fireEvent.click(
    screen.getByRole("link", { name: "Test navigation request" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: first.prompt })).toHaveProperty(
      "value",
      "My unsaved answer",
    ),
  );
  expect(screen.queryByRole("textbox", { name: second.prompt })).toBeNull();
  expect(
    screen.getByRole("searchbox", { name: "Filter Needs you" }),
  ).toHaveProperty("value", "");
});

it("opens a failed-upload form from its file task without resolving or answering it", async () => {
  const task = ask(0, "upload-repair", "Resume — upload failed", "file");
  const openApplication = vi.fn(() => Promise.resolve(true));
  Object.assign(window.nestor, { jobFinder: { openApplication } });
  show();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open application",
    }),
  );
  await waitFor(() =>
    expect(openApplication).toHaveBeenCalledWith({ id: claimed[0]!.id }),
  );
  // A refused upload belongs to this one application: nothing offers to
  // save it for other forms.
  expect(screen.queryByText("Remember for matching questions")).toBeNull();
  expect(
    screen.getByText(
      "This is for this application only. Nothing is saved for other forms.",
    ),
  ).toBeTruthy();
  expect(applications.needsYou.details(task.id)?.task.id).toBe(task.id);
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
});

it("identifies the attempted CV and defaults its file type from the recorded upload", async () => {
  const row = claimed[0]!;
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "upload_repair",
    key: "upload_repair",
    scope: {},
    prompt: "Choose a file or drop it here — upload failed",
    kind: "question",
    input: "file",
    options: [],
    askReason: {
      kind: "page_refused",
      check: "upload_acceptance",
      detail: "network/file_size",
      selectedDocument: {
        kind: "resume",
        label: "Your CV",
        fileName: "synthetic-resume.pdf",
      },
    },
  });
  show();
  expect(
    await screen.findByText(
      "Attempted resume/CV: Your CV (synthetic-resume.pdf)",
    ),
  ).toBeTruthy();
  expect(screen.getByLabelText<HTMLSelectElement>("File type").value).toBe(
    "resume",
  );
});

it("hands Fill's Next to the person: open the form, press it, and continue", async () => {
  const task = ask(
    0,
    "step_handover",
    'Press "Save and continue" on the site, then continue',
  );
  const openApplication = vi.fn(() => Promise.resolve(true));
  Object.assign(window.nestor, { jobFinder: { openApplication } });
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Open application" }),
  );
  await waitFor(() =>
    expect(openApplication).toHaveBeenCalledWith({ id: claimed[0]!.id }),
  );
  // Nothing to type and nothing to save for other forms.
  expect(screen.queryByText("Remember for matching questions")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "I pressed it, continue" }),
  );
  await waitFor(() =>
    expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued"),
  );
  expect(
    applications.needsYou.fieldAnswer(claimed[0]!.id, "step_handover")?.answer,
  ).toBe("Pressed on the site");
  // The item is done; the run picks the form up where the person left it.
  expect(applications.needsYou.details(task.id)).toBeNull();
});

it("says Nestor pressed an unconfirmed step once, and never says Fill presses no buttons", async () => {
  const row = claimed[0]!;
  const detail =
    'Nestor pressed "Save and Continue" once on step 1 of 3, but the form did not show step 2 of 3 afterwards. It will not press it again. Check the form; if that step is not done, press "Save and Continue" yourself.';
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "step_handover",
    key: "step_handover_unconfirmed",
    scope: {},
    prompt: 'Press "Save and Continue" on the site, then continue',
    kind: "question",
    input: "text",
    options: [],
    askReason: { kind: "page_refused", check: "step_not_confirmed", detail },
  });
  show();
  expect(
    await screen.findByText(
      "Nestor pressed this step's button once, but the form did not show the next step.",
    ),
  ).toBeTruthy();
  expect(
    screen.queryByText(
      "Nestor filled it in, but the site still marks it unanswered.",
    ),
  ).toBeNull();
  expect(
    screen.queryByText(/never presses the form's own buttons/u),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "I pressed it, continue" }),
  ).toBeTruthy();
});

it("says why a step handover is the person's, never that the site marks it unanswered", async () => {
  const row = claimed[0]!;
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "step_handover",
    key: "step_handover",
    scope: {},
    prompt: 'Press "Save and Continue" on the site, then continue',
    kind: "question",
    input: "text",
    options: [],
    askReason: {
      kind: "page_refused",
      check: "step_handover",
      detail:
        "This step has no step counter, so Nestor leaves the press to you.",
    },
  });
  show();
  expect(
    await screen.findByText(
      "Nestor could not prove this button only moves the form to its next step, so pressing it is yours.",
    ),
  ).toBeTruthy();
  expect(
    screen.queryByText(
      "Nestor filled it in, but the site still marks it unanswered.",
    ),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "I pressed it, continue" }),
  ).toBeTruthy();
});

/** Apply's record of one application, as the bridge returns it. */
function recordOf(
  id: number,
  reviewCard: ApplicationDetails["reviewCard"],
): Promise<ApplicationDetails> {
  return Promise.resolve({
    application: applications.getApplication(id)!,
    summary: null,
    detail: null,
    resumeFileName: null,
    reviewCard,
    receipt: null,
  });
}
/** The pane's lead line, once the application's record has loaded. */
function leadLine() {
  return waitFor(() => {
    const line = document.querySelector("[data-action-needed]");
    if (!line?.textContent?.includes("Sent:")) throw new Error("No line");
    return line.textContent;
  });
}

it("leads a question with its exact instruction, what was filled and an honest sent status", async () => {
  ask(0);
  const getApplicationDetails = vi.fn(({ id }: { id: number }) =>
    recordOf(id, {
      siteLabel: "Employer 0",
      pageUrl: null,
      answers: [
        {
          question: "Full name",
          answer: "Jamie Rivers",
          source: "Profile",
          written: false,
          groundedIn: [],
        },
      ],
      attachments: [],
      intermediateSaved: false,
      letter: null,
      waitingOnYou: [],
      preparedAt: new Date().toISOString(),
    }),
  );
  Object.assign(window.nestor, { jobFinder: { getApplicationDetails } });
  show();
  expect(await leadLine()).toMatch(
    /^ACTION NEEDED — Employer 0: Give your answer to “What is your notice period\?”\. Done so far: filled 1 field \(.+\)\. Sent: no application send recorded\. Whether the site saved answers on its own is not verified\.$/u,
  );
  expect(getApplicationDetails).toHaveBeenCalledWith({ id: claimed[0]!.id });
  // The question stays the pane's title, and its answer controls are kept.
  expect(
    screen.getByRole("heading", { name: "What is your notice period?" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Save and continue" }),
  ).toBeTruthy();
});

it("leads a site sign-in with the site and recorded step, and says when the record cannot be read", async () => {
  applications.needsYou.request({
    applicationId: claimed[0]!.id,
    attempt: claimed[0]!.attempt,
    fieldKey: "site_access",
    key: "access",
    kind: "sign_in",
    scope: { siteOrigin: "https://jobs.example.test" },
    prompt: "Sign in first",
    input: "text",
    options: [],
  });
  Object.assign(window.nestor, {
    jobFinder: {
      getApplicationDetails: ({ id }: { id: number }) => recordOf(id, null),
    },
  });
  show();
  expect(await leadLine()).toBe(
    "ACTION NEEDED — jobs.example.test: Sign in on the site in the browser, then press “Check again”. Done so far: nothing is recorded on the form yet. Sent: no application send recorded.",
  );
  const pane = document.getElementById("list-detail")!;
  expect(pane.textContent?.match(/Sign in first/gu)).toHaveLength(1);
  expect(
    screen.getByRole("heading", { name: "Sign in to continue" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open in browser" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  cleanup();
  // No bridge to the record: the line says so instead of claiming a state.
  Object.assign(window.nestor, {
    jobFinder: {
      getApplicationDetails: () => Promise.reject(new Error("offline")),
    },
  });
  show();
  expect(await leadLine()).toMatch(
    /Done so far: not available right now\. Sent: not available right now; check the application in Applications\.$/u,
  );
});

it("answers a shared question only for the role opened from another screen", async () => {
  const start = useWorkbench();
  const common = ask(0);
  expect(ask(1).id).toBe(common.id);
  expect(ask(2).id).toBe(common.id);
  const target = claimed[1]!;
  show(itemDetailsRoute(common.id, target.id));
  const field = await screen.findByRole("textbox", { name: common.prompt });
  expect(screen.queryByText("Remember for matching questions")).toBeNull();
  const heading = document.querySelector("[data-needs-question-header]");
  expect(heading?.textContent).toContain("Engineer 1 at Employer 1");
  expect(heading?.textContent).not.toContain("Engineer 0");
  expect(
    document.querySelector("[data-action-needed]")?.textContent,
  ).not.toContain(common.prompt);
  expect(screen.getByRole("combobox", { name: "Role" })).toHaveProperty(
    "value",
    String(target.id),
  );
  fireEvent.change(field, { target: { value: "Six weeks" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() => expect(start).toHaveBeenCalledWith(true));
  expect(
    applications.needsYou.details(common.id)?.applications.map((a) => a.id),
  ).toEqual([claimed[0]!.id, claimed[2]!.id]);
  expect(applications.needsYou.forApplication(target.id)).toHaveLength(0);
  expect(applications.needsYou.findAnswer(common.key)).toBeNull();
});

it("does not offer to answer another role when the linked one has moved on", async () => {
  useWorkbench();
  const common = ask(0);
  show(itemDetailsRoute(common.id, claimed[1]!.id));
  await screen.findByText(
    /This application is no longer waiting for this answer/,
  );
  expect(screen.queryByRole("textbox", { name: common.prompt })).toBeNull();
  expect(
    screen
      .getByRole("link", { name: "See who still needs an answer" })
      .getAttribute("href"),
  ).toBe(itemDetailsRoute(common.id));
});

it("keeps the uncertain receipt list available without covering a linked task", async () => {
  const task = ask(0);
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: ({ state }: { state: string }) =>
        Promise.resolve({
          rows:
            state === "uncertain"
              ? [{ ...claimed[2]!, state, uncertainSendCount: 1 }]
              : [],
          nextCursor: null,
        }),
    },
  });
  show(itemDetailsRoute(task.id, claimed[0]!.id));
  await screen.findByRole("textbox", { name: task.prompt });
  const card = await screen.findByRole("region", {
    name: "Check uncertain sends",
  });
  const toggle = within(card).getByRole("button", { name: "Show receipts" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(
    within(card).getByRole("button", { name: "Check with AI" }),
  ).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "Hide receipts" }));
  expect(
    within(card).queryByRole("button", { name: "Check with AI" }),
  ).toBeNull();
});

it("opens a shared upload on the exact role and keeps the file there after leaving All items", async () => {
  useWorkbench();
  const upload = ask(0, "portfolio", "Portfolio — upload failed", "file");
  expect(ask(1, "portfolio", upload.prompt, "file").id).toBe(upload.id);
  const target = claimed[1]!;
  const importCandidateAsset = vi.fn().mockResolvedValue({
    status: "imported",
    asset: { id: "test-pdf", originalName: "sample.pdf" },
  });
  const openApplication = vi
    .fn()
    .mockResolvedValue({ opened: true, retained: true });
  Object.assign(window.nestor, {
    jobFinder: { importCandidateAsset, openApplication },
  });
  const view = show(
    `/job-finder/actions?view=application&applicationId=${target.id}`,
  );
  fireEvent.click(await screen.findByRole("link", { name: upload.prompt }));
  const role = await screen.findByRole("combobox", { name: "Role" });
  expect(role).toHaveProperty("value", String(target.id));
  fireEvent.click(screen.getByRole("button", { name: "Open application" }));
  await waitFor(() =>
    expect(openApplication).toHaveBeenCalledWith({ id: target.id }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose a file" }));
  await screen.findByText("Use sample.pdf");
  expect(importCandidateAsset.mock.calls).toMatchObject([
    [{ forJob: { jobId: String(target.jobId) } }],
  ]);
  view.unmount();
  await waitFor(() =>
    expect(
      applications.needsYou.details(upload.id)?.draft?.workbench
        ?.applicationIds,
    ).toEqual([target.id]),
  );
  const other = show(
    `/job-finder/actions?view=application&applicationId=${claimed[0]!.id}`,
  );
  fireEvent.click(await screen.findByRole("link", { name: upload.prompt }));
  const saved = await screen.findByRole("link", {
    name: "Review saved selection",
  });
  expect(screen.queryByText("Use sample.pdf")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Save and continue" }),
  ).toBeNull();
  fireEvent.click(saved);
  await screen.findByText("Use sample.pdf");
  other.unmount();
  show();
  expect(await screen.findByRole("combobox", { name: "Role" })).toHaveProperty(
    "value",
    String(target.id),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() =>
    expect(applications.getApplication(target.id)?.state).toBe("queued"),
  );
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  expect(applications.needsYou.details(upload.id)?.draft).toBeNull();
  expect(
    applications.needsYou.fieldAnswer(target.id, "portfolio")?.answer,
  ).toContain("test-pdf");
  expect(applications.needsYou.counts().saved).toBe(0);
});

it("waits for the exact role on a shared page handoff, and continues only that role", async () => {
  useWorkbench();
  const step = ask(
    0,
    "step_handover",
    'Press "Continue" on the site, then continue',
  );
  expect(ask(1, "step_handover", step.prompt).id).toBe(step.id);
  show();
  const press = await screen.findByRole("button", {
    name: "I pressed it, continue",
  });
  expect(press).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByRole("combobox", { name: "Role" }), {
    target: { value: String(claimed[1]!.id) },
  });
  fireEvent.click(press);
  await waitFor(() =>
    expect(applications.getApplication(claimed[1]!.id)?.state).toBe("queued"),
  );
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  expect(applications.needsYou.details(step.id)?.draft).toBeNull();
});

it("lets the person say a failed upload is attached on the site, which continues the form", async () => {
  const task = ask(0, "upload-repair", "Resume — upload failed", "file");
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "It's attached on the site" }),
  );
  await waitFor(() =>
    expect(applications.needsYou.details(task.id)).toMatchObject({
      task: { id: task.id },
    }),
  );
  await waitFor(() =>
    expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued"),
  );
  expect(
    applications.needsYou.fieldAnswer(claimed[0]!.id, "upload-repair")?.answer,
  ).toBe("Attached on the site");
});

it.each([false, true])(
  "All items answers the listed 12 roles and undoes the exact scope (remember: %s)",
  async (remember) => {
    claimed = claimJobs(13, "Acme");
    const memory = applications.needsYou;
    const scope = { siteOrigin: "https://jobs.example.test" };
    const options = [...Array.from({ length: 10 }, (_, i) => String(i)), "10+"];
    const tasks = claimed.map((_, index) =>
      request(index, {
        key: index < 12 ? "with-zero" : "without-zero",
        prompt: "How many companies have you worked for?",
        input: "choice",
        reusePrompt: true,
        options: index < 12 ? options : options.slice(1),
        scope,
      }),
    );
    const first = tasks[0]!;
    const extra = tasks[12]!;
    expect(memory.details(first.id)?.applications).toHaveLength(12);
    expect(memory.details(extra.id)?.applications).toHaveLength(1);
    show();
    fireEvent.click(await screen.findByRole("radio", { name: "3" }));
    const save = screen.getByRole("checkbox", {
      name: "Remember for matching questions",
    });
    expect(save.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/Only for 12 listed roles/)).toBeTruthy();
    if (remember) {
      fireEvent.click(save);
      expect(
        screen.getByText(/For 12 listed roles and matching questions/),
      ).toBeTruthy();
      expect(
        screen.getByText(
          /Saves for jobs.example.test.*even if their options differ/,
        ),
      ).toBeTruthy();
      await screen.findByText(
        "Also answers an open question for Engineer 12 at Acme.",
      );
      fireEvent.click(screen.getByRole("radio", { name: "0" }));
      await waitFor(() =>
        expect(screen.queryByText(/Also answers an open question/)).toBeNull(),
      );
      fireEvent.click(screen.getByRole("radio", { name: "3" }));
      await screen.findByText(
        "Also answers an open question for Engineer 12 at Acme.",
      );
      expect(memory.counts().saved).toBe(0);
      expect(memory.list().total).toBe(2);
    }
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(
      screen.getByText(
        remember
          ? /Answered 2 items. 13 applications queued/
          : /Answered 1 item. 12 applications queued/,
      ),
    ).toBeTruthy();
    expect(memory.details(first.id)).toBeNull();
    expect(memory.details(extra.id) === null).toBe(remember);
    expect(memory.findAnswer(first.key, scope)).toBe(remember ? "3" : null);
    expect(memory.findAnswer(first.key)).toBeNull();
    expect(memory.answerProgress()).toHaveLength(remember ? 13 : 12);
    expect(applications.getApplication(claimed[12]!.id)?.state).toBe(
      remember ? "queued" : "needs_you",
    );
    fireEvent.click(undo);
    await screen.findByText("Undone.");
    expect(memory.details(first.id)?.applications).toHaveLength(12);
    expect(memory.details(extra.id)?.applications).toHaveLength(1);
    expect(memory.details(first.id)?.draft).toMatchObject({
      answer: "3",
      remember,
    });
    // Both cards have the same prompt. Undo should show the restored draft,
    // not a blank copy of the question for the remaining role.
    await screen.findByRole("radio", { name: "3", checked: true });
    expect(
      screen.getByRole("checkbox", {
        name: "Remember for matching questions",
        checked: remember,
      }),
    ).toBeTruthy();
    expect(memory.answerProgress()).toEqual([]);
    expect(memory.counts().saved).toBe(0);
    for (const row of claimed) {
      expect(applications.getApplication(row.id)?.state).toBe("needs_you");
      expect(memory.answeredFields(row.id)).toEqual([]);
    }
  },
);

it("shows the next question with current progress and restores the draft before the store debounce", async () => {
  const first = ask(0);
  ask(1);
  const next = ask(2, "city", "Current city");
  let finish!: () => void;
  const read = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const applicationsForJobs = vi.fn(
    async ({ jobIds }: { jobIds: number[] }) => {
      await read;
      return applications.forJobs(jobIds);
    },
  );
  Object.assign(window.nestor, { jobFinder: { applicationsForJobs } });
  show();
  const input = await screen.findByRole("textbox", { name: first.prompt });
  vi.useFakeTimers();
  try {
    fireEvent.change(input, { target: { value: "Four weeks" } });
    await act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Save and continue" }),
      );
      return vi.advanceTimersByTimeAsync(0);
    });
    expect(applicationsForJobs).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Loading question…")).toBeNull();
    expect(screen.queryByText("Checking applications…")).toBeNull();
    expect(screen.getByDisplayValue("Four weeks")).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("button", { name: "All items 2" })).toBeTruthy();
    expect(input.closest("[inert]")?.getAttribute("data-needs-detail-id")).toBe(
      String(first.id),
    );
    expect(
      screen.getByRole("button", {
        name: /^What is your notice period/,
        current: true,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: next.prompt })).toBeNull();
    await act(() => {
      finish();
      return read;
    });
    expect(screen.getByRole("textbox", { name: next.prompt })).toBeTruthy();
    expect(screen.getByText("2 applications · 2 queued")).toBeTruthy();
    expect(screen.getByRole("button", { name: "All items 1" })).toBeTruthy();
    expect(document.querySelector("[data-answer-application]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));
    expect(
      document
        .querySelector("[data-answer-application]")
        ?.getAttribute("data-answer-application"),
    ).toBe(String(applications.needsYou.answerProgress()[0]!.id));
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      return vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByDisplayValue("Four weeks")).toBeTruthy();
    expect(screen.getByRole("button", { name: "All items 2" })).toBeTruthy();
    expect(screen.queryByText("Queued for Apply")).toBeNull();
    expect(document.querySelector("[data-answer-progress]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])(
  "keeps the current row and pane together during Undo (navigate: %s)",
  async (navigate) => {
    const first = ask(0);
    const next = ask(1, "city", "Current city");
    const third = ask(2, "country", "Current country");
    show();
    fireEvent.change(
      await screen.findByRole("textbox", { name: first.prompt }),
      {
        target: { value: "Four weeks" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    const city = await screen.findByRole("textbox", { name: next.prompt });
    const run = window.nestor.needsYou.run.bind(window.nestor.needsYou);
    let finish!: () => void;
    const read = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const restoring = vi.fn(() => read);
    Object.assign(window.nestor.needsYou, {
      run: async (...args: Parameters<typeof run>) => {
        if (
          args[0] === "get_need" &&
          "id" in args[1] &&
          args[1].id === first.id
        )
          await restoring();
        return run(...args);
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restoring).toHaveBeenCalled());
    expect(screen.getByRole("textbox", { name: next.prompt })).toBe(city);
    expect(
      screen.getByRole("button", { name: /^Current city/, current: true }),
    ).toBeTruthy();
    expect(screen.queryByText("Loading question…")).toBeNull();
    if (navigate) {
      fireEvent.click(screen.getByRole("button", { name: /^Current country/ }));
      fireEvent.change(
        await screen.findByRole("textbox", { name: third.prompt }),
        {
          target: { value: "Ireland" },
        },
      );
    }
    await act(() => {
      finish();
      return read;
    });
    if (navigate) {
      expect(screen.getByDisplayValue("Ireland")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /^Current city/ }));
      await waitFor(() =>
        expect(applications.needsYou.details(third.id)?.draft?.answer).toBe(
          "Ireland",
        ),
      );
    } else {
      expect(await screen.findByDisplayValue("Four weeks")).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: /^What is your notice period/,
          current: true,
        }),
      ).toBeTruthy();
      expect(restoring).toHaveBeenCalledTimes(1);
    }
  },
);

it("restores an editable draft when Undo overtakes automatic advancement", async () => {
  const first = ask(0);
  ask(1, "city", "Current city");
  const run = window.nestor.needsYou.run.bind(window.nestor.needsYou);
  Object.assign(window.nestor.needsYou, {
    run: async (...args: Parameters<typeof run>) => {
      if (args[0] === "get_need" && "id" in args[1] && args[1].id !== first.id)
        return new Promise<never>(() => undefined);
      return run(...args);
    },
  });
  Object.assign(window.nestor, {
    jobFinder: { applicationsForJobs: () => new Promise(() => undefined) },
  });
  show();
  const input = await screen.findByRole("textbox", { name: first.prompt });
  vi.useFakeTimers();
  try {
    fireEvent.change(input, { target: { value: "Four weeks" } });
    await act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Save and continue" }),
      );
      return vi.advanceTimersByTimeAsync(0);
    });
    expect(input).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(120));
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      return vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByDisplayValue("Four weeks")).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("button", { name: "All items 2" })).toBeTruthy();
    expect(document.querySelector("[data-answer-progress]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the next question usable while a slow application read continues", async () => {
  const first = ask(0);
  const next = ask(1, "city", "Current city");
  Object.assign(window.nestor, {
    jobFinder: { applicationsForJobs: () => new Promise(() => undefined) },
  });
  show();
  const input = await screen.findByRole("textbox", { name: first.prompt });
  fireEvent.change(input, { target: { value: "Four weeks" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await screen.findByText("Checking applications…");
  expect(
    await screen.findByRole("textbox", { name: next.prompt }),
  ).toBeTruthy();
});

it("keeps the current question when Undo skips a run that already started", async () => {
  const first = ask(0);
  const next = ask(1, "city", "Current city");
  Object.assign(window.nestor, {
    jobFinder: {
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
    },
  });
  show();
  fireEvent.change(await screen.findByRole("textbox", { name: first.prompt }), {
    target: { value: "Four weeks" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await screen.findByText("Queued for Apply");
  act(() => {
    expect(applications.claimNext()?.id).toBe(claimed[0]!.id);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Nothing was undone. 1 application already resumed.");
  expect(await screen.findByText("Filling in application…")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /^What is your notice period/ }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "All items 1" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: next.prompt })).toBeTruthy();
  expect(screen.queryByText("Queued for Apply")).toBeNull();
  // The running form keeps the answer: it is named there, one press from
  // the application, on the same compact bar.
  const bar = document.querySelector("[data-answer-progress-compact]")!;
  expect(
    bar.querySelector("[data-answer-retained-summary]")?.textContent,
  ).toBe("Kept “Four weeks”");
  fireEvent.click(
    within(bar as HTMLElement).getByRole("button", { name: "Show" }),
  );
  expect(
    (await screen.findByText(/Undo didn’t reach this form/u)).textContent,
  ).toMatch(/earlier answer to “What is your notice period.*”: “Four weeks”$/u);
});

it("doesn’t move a new edit when the previous Save finishes late", async () => {
  const first = ask(0);
  ask(1, "city", "Current city");
  const third = ask(2, "country", "Current country");
  let finish!: () => void;
  const applying = new Promise<void>((resolve) => {
    finish = resolve;
  });
  useWorkbench().mockReturnValueOnce(applying);
  show();
  fireEvent.change(await screen.findByRole("textbox", { name: first.prompt }), {
    target: { value: "Four weeks" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() =>
    expect(applications.needsYou.details(first.id)).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Current country/ }));
  fireEvent.change(await screen.findByRole("textbox", { name: third.prompt }), {
    target: { value: "Ireland" },
  });
  await act(() => {
    finish();
    return applying;
  });
  expect(screen.getByDisplayValue("Ireland")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(screen.getByDisplayValue("Ireland")).toBeTruthy();
});

it("leaves a different draft open when an earlier answer is undone", async () => {
  const first = ask(0);
  const other = ask(0, "city", "Current city");
  show();
  fireEvent.change(await screen.findByRole("textbox", { name: first.prompt }), {
    target: { value: "Four weeks" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  fireEvent.change(await screen.findByRole("textbox", { name: other.prompt }), {
    target: { value: "Dublin" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(screen.getByDisplayValue("Dublin")).toBeTruthy();
  expect(applications.needsYou.waitingQuestions()).toHaveLength(2);
});

it("doesn’t extend a listed-only save to a role that joined after the editor read it", async () => {
  const task = ask(0);
  const memory = applications.needsYou;
  const displayed = memory.details(task.id)!.applications;
  expect(ask(1).id).toBe(task.id);
  await expect(
    window.nestor.needsYou.triage("answer_needs_you_group", {
      taskIds: [task.id],
      answerScope: "listed",
      applicationIds: displayed.map((row) => row.id),
      answer: "One month",
    }),
  ).rejects.toThrow("The waiting roles changed");
  expect(memory.details(task.id)?.applications).toHaveLength(2);
  expect(memory.answerProgress()).toEqual([]);
  expect(memory.counts().saved).toBe(0);
});

it("removes partial answer progress on Undo and keeps other blockers out of the receipt", async () => {
  const first = ask(0);
  const second = ask(0, "city", "Current city");
  Object.assign(window.nestor, {
    jobFinder: {
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
    },
  });
  show();
  fireEvent.change(await screen.findByRole("textbox", { name: first.prompt }), {
    target: { value: "Four weeks" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await screen.findByRole("textbox", { name: second.prompt });
  const progress = await screen.findByRole("region", {
    name: "Applications continued from Needs you",
  });
  expect(screen.getByText("Answered 1 item.")).toBeTruthy();
  expect(screen.queryByText(/Other steps are still waiting/)).toBeNull();
  expect(applications.needsYou.answerProgress()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(progress.isConnected).toBe(false));
  expect(applications.needsYou.waitingQuestions()).toHaveLength(2);
});

it("undoes every item of a shared Workbench draft saved from All items even if Apply cannot start", async () => {
  const start = useWorkbench();
  start.mockRejectedValueOnce(new Error("Runner unavailable"));
  const memory = applications.needsYou;
  const first = request(0, { key: "one", factKey: "notice" });
  const second = request(1, {
    key: "two",
    factKey: "notice",
    prompt: "Notice period?",
  });
  const workbench = {
    taskIds: [first.id, second.id],
    profileTarget: null,
    applicationIds: [],
  };
  memory.saveDraft({
    id: first.id,
    revision: 0,
    answer: "One week",
    remember: true,
    workbench,
  });
  show();
  await screen.findByText(/For all sites.*Workbench/);
  await screen.findByText(
    "Also answers an open question for Engineer 1 at Employer 1.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await screen.findByText(/Apply couldn’t start. Runner unavailable/);
  expect(memory.counts().saved).toBe(1);
  expect(memory.answerProgress()).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(memory.details(first.id)?.draft).toMatchObject({
    workbench,
    answer: "One week",
  });
  expect(memory.waitingQuestions()).toHaveLength(2);
  expect(memory.counts().saved).toBe(0);
  expect(memory.answerProgress()).toEqual([]);
});

it("keeps the editor on its task when new work arrives, and one remembered answer releases both applications", async () => {
  const first = ask(0);
  expect(ask(1).id).toBe(first.id);
  show();
  const answer = await screen.findByRole("textbox", { name: first.prompt });
  fireEvent.change(answer, { target: { value: "Four weeks" } });
  let later = first;
  act(() => {
    later = ask(2, "travel", "Can you travel?", "boolean");
  });
  expect(screen.getByRole("textbox", { name: first.prompt })).toBe(answer);
  expect(answer).toHaveProperty("value", "Four weeks");
  fireEvent.click(screen.getByText("Remember for matching questions"));
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() =>
    expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued"),
  );
  expect(applications.getApplication(claimed[1]!.id)?.state).toBe("queued");
  expect(applications.needsYou.findAnswer("notice")).toBe("Four weeks");
  expect(applications.needsYou.details(later.id)?.draft).toBeNull();
  await screen.findByRole("button", { name: "Yes" });
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(applications.getApplication(claimed[2]!.id)?.state).toBe("needs_you");
});

it.each([false, true])(
  "confirms a suggested page value in one click, or edits it first (edit: %s)",
  async (edit) => {
    const task = ask(0, "start-date", "When could you start?");
    applications.needsYou.saveDraft({
      id: task.id,
      answer: "2026-11-15",
      remember: true,
      revision: 0,
    });
    show();
    const field = await screen.findByRole("textbox", { name: task.prompt });
    expect(field).toHaveProperty("value", "2026-11-15");
    expect(
      screen.getByText(/Review this draft answer before saving/),
    ).toBeTruthy();
    expect(applications.needsYou.findAnswer(task.key)).toBeNull();
    if (edit) fireEvent.change(field, { target: { value: "2026-11-16" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await waitFor(() =>
      expect(applications.needsYou.findAnswer(task.key)).toBe(
        edit ? "2026-11-16" : "2026-11-15",
      ),
    );
    expect(applications.needsYou.list().total).toBe(0);
  },
);

it("a text question gains its native Yes/No choices without adding a card or losing the person's draft", async () => {
  const row = claimed[0]!;
  const prompt = "Are you over the age of 21?";
  const requested = applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "age-text",
    key: "age-text",
    scope: {},
    kind: "question",
    input: "text",
    options: [],
    reusePrompt: true,
    prompt,
  });
  if (requested.status !== "needs_you") throw new Error("Expected a question.");
  show();
  fireEvent.change(await screen.findByRole("textbox", { name: prompt }), {
    target: { value: "No" },
  });
  act(() => {
    applications.needsYou.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "age-boolean",
      key: "age-boolean",
      scope: {},
      kind: "question",
      input: "boolean",
      options: ["Yes", "No"],
      reusePrompt: true,
      prompt,
    });
  });
  const no = await screen.findByRole("button", { name: "No", pressed: true });
  expect(no).toBeTruthy();
  fireEvent.click(screen.getByText("Remember for matching questions"));
  expect(applications.needsYou.list().total).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() => expect(applications.needsYou.list().total).toBe(0));
  expect(applications.needsYou.findAnswer(requested.task.key)).toBe("No");
});

it("restores an exact question draft after leaving and returning", async () => {
  const first = ask(0);
  ask(1, "travel", "Can you travel?", "boolean");
  show();
  fireEvent.change(await screen.findByRole("textbox", { name: first.prompt }), {
    target: { value: "Two weeks" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Can you travel/ }));
  await screen.findByRole("button", { name: "Yes" });
  await waitFor(() =>
    expect(applications.needsYou.details(first.id)?.draft?.answer).toBe(
      "Two weeks",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /^What is your notice/ }));
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: first.prompt })).toHaveProperty(
      "value",
      "Two weeks",
    ),
  );
});

it("edits and forgets remembered answers from Needs you", async () => {
  const first = ask(0, "travel", "Can you travel?", "boolean");
  applications.needsYou.answer({ id: first.id, answer: "No", remember: true });
  show(SAVED_ROUTE);
  const pane = await screen.findByRole("region", { name: "Saved answer" });
  fireEvent.click(await within(pane).findByRole("button", { name: "Yes" }));
  fireEvent.click(within(pane).getByRole("button", { name: "Save answer" }));
  await waitFor(() =>
    expect(applications.needsYou.findAnswer("travel")).toBe("Yes"),
  );
  fireEvent.click(within(pane).getByRole("button", { name: "Forget answer" }));
  await waitFor(() => expect(applications.needsYou.counts().saved).toBe(0));
});

it("saves numeric answers before Apply and reuses the same facts in number or text fields", async () => {
  show(SAVED_ROUTE);
  for (const [prompt, answer] of [
    ["Years of analysis experience", "5"],
    ["Years of coordination experience", "14"],
  ]) {
    fireEvent.click(screen.getByRole("button", { name: "Add answer" }));
    const pane = await screen.findByRole("region", {
      name: "New saved answer",
    });
    fireEvent.change(within(pane).getByLabelText("Question"), {
      target: { value: prompt },
    });
    fireEvent.change(within(pane).getByLabelText("Your answer"), {
      target: { value: answer },
    });
    fireEvent.click(within(pane).getByRole("button", { name: "Save answer" }));
    await waitFor(() =>
      expect(
        applications.needsYou.listAnswers({ text: prompt }).rows.length,
      ).toBe(1),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "New saved answer" }),
      ).toBeNull(),
    );
  }
  const lookup = [
    {
      key: "number-analysis",
      prompt: "Years of analysis experience?",
      reusePrompt: true,
    },
    {
      key: "text-coordination",
      prompt: "Years of coordination experience",
      reusePrompt: true,
    },
  ];
  expect(
    applications.needsYou
      .answersForQuestions(claimed[0]!.id, lookup, "https://jobs.example.test")
      .map((value) => value.answer),
  ).toEqual(["5", "14"]);
  expect(
    applications.needsYou.request({
      applicationId: claimed[0]!.id,
      attempt: claimed[0]!.attempt,
      fieldKey: "years",
      key: "number-analysis",
      prompt: lookup[0]!.prompt,
      scope: {},
      kind: "question",
      input: "number",
      options: [],
      reusePrompt: true,
    }),
  ).toEqual({ status: "answered", answer: "5" });
  expect(applications.needsYou.list().rows).toEqual([]);
});

it("shows concise rail titles and keeps each blocked posting's manual link in the detail", async () => {
  for (const [index, row] of claimed.slice(0, 2).entries()) {
    applications.needsYou.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "site_access",
      key: "access:https://jobs.example.test",
      kind: "sign_in",
      scope: { siteOrigin: "https://jobs.example.test" },
      prompt: `Open https://jobs.example.test/${index} in Chrome. The site refused this browser.`,
      input: "text",
      options: [],
      blockedUrl: `https://jobs.example.test/${index}`,
    });
    applications.block(row.id, row.attempt, "The site refused this browser.");
  }
  const open = vi.spyOn(window.nestor.needsYou, "run");
  show();
  await screen.findByRole("heading", { name: "Finish it in your own browser" });
  expect(applications.needsYou.list().total).toBe(2);
  const headlines = screen.getAllByText("Finish in your own browser");
  expect(headlines).toHaveLength(2);
  for (const title of headlines)
    expect(title.closest("[data-list-row-id]")?.textContent).not.toMatch(
      /https?:\/\//u,
    );
  expect(screen.getByText("https://jobs.example.test/0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save answer" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open in my browser" }));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("open_need", {
      id: applications.needsYou.list().rows[0]!.id,
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Open in Nestor" })
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open in Nestor" }));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("open_need", {
      id: applications.needsYou.list().rows[0]!.id,
      browser: "nestor",
    }),
  );
  fireEvent.click(headlines[1]!);
  expect(await screen.findByText("https://jobs.example.test/1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open in my browser" }));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("open_need", {
      id: applications.needsYou.list().rows[1]!.id,
    }),
  );
  expect(applications.listApplications({ state: "blocked" }).rows).toHaveLength(
    2,
  );
});

it("shows each same-site challenge's instructions and opens the selected application", async () => {
  const prompts = [
    "Attach the resume again on the first posting.",
    "Restore the location on the second posting.",
  ];
  const tasks = prompts.map((prompt, index) =>
    applications.needsYou.request({
      applicationId: claimed[index]!.id,
      attempt: claimed[index]!.attempt,
      fieldKey: "site_access",
      key: "site_access",
      kind: "captcha",
      scope: { siteOrigin: "https://jobs.example.test" },
      prompt,
      input: "text",
      options: [],
    }),
  );
  const open = vi.spyOn(window.nestor.needsYou, "run");
  show();
  for (const [index, requested] of tasks.entries()) {
    if (requested.status !== "needs_you") throw new Error("Missing task");
    if (index > 0) fireEvent.click(screen.getByText(prompts[index]!));
    const pane = within(
      await screen.findByRole("region", { name: "Task details" }),
    );
    expect(await pane.findByText(prompts[index]!)).toBeTruthy();
    expect(
      pane.getByText(`Engineer ${index} · Employer ${index} · Remote`),
    ).toBeTruthy();
    fireEvent.click(pane.getByRole("button", { name: "Open in browser" }));
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith("open_need", { id: requested.task.id }),
    );
  }
});

it("shows a site step in the model's words and opens it in Nestor", async () => {
  const prompt = "Decide whether to subscribe before applying.";
  const [row] = claimed;
  const requested = applications.needsYou.request({
    applicationId: row!.id,
    attempt: row!.attempt,
    fieldKey: "site_access",
    key: "site_access",
    kind: "other",
    scope: { siteOrigin: "https://jobs.example.test" },
    pageUrl: "https://jobs.example.test/checkout",
    prompt,
    input: "text",
    options: [],
  });
  if (requested.status !== "needs_you") throw new Error("Missing task");
  const open = vi.spyOn(window.nestor.needsYou, "run");
  show();
  const pane = within(
    await screen.findByRole("region", { name: "Task details" }),
  );
  expect(
    await pane.findByRole("heading", { name: "Continue on the site" }),
  ).toBeTruthy();
  expect(pane.getByText(prompt)).toBeTruthy();
  expect(
    pane.queryByRole("heading", { name: /captcha|verification/i }),
  ).toBeNull();
  expect(pane.queryByRole("button", { name: "Open in my browser" })).toBeNull();
  fireEvent.click(pane.getByRole("button", { name: "Open in Nestor" }));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("open_need", { id: requested.task.id }),
  );
});

it("keeps a resumed sign-in application's context and reports checking as status", async () => {
  const row = claimed[0]!;
  const requested = applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "site_access",
    key: "access",
    kind: "sign_in",
    scope: { siteOrigin: "https://jobs.example.test" },
    prompt: "Sign in first",
    input: "text",
    options: [],
  });
  if (requested.status !== "needs_you") throw new Error("Missing sign-in task");
  const run = createNeedsYouCommandRunner(() => applications, {
    retry: async () => {},
    open: () => Promise.resolve(false),
    check: () => {
      jobs
        .sql("UPDATE applications SET state='running' WHERE id=?")
        .run(row.id);
      return Promise.resolve(false);
    },
  });
  Object.assign(window.nestor, { needsYou: { run } });
  show();
  await screen.findByRole("heading", { name: "Sign in to continue" });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  const checking = await screen.findByText(
    "Job Finder is checking the application with your browser sign-in. This item stays until access is confirmed.",
  );
  expect(checking.getAttribute("role")).toBe("status");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    applications.needsYou.details(requested.task.id)?.applications,
  ).toMatchObject([{ id: row.id, state: "running" }]);
  fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
  const opening = await screen.findByText(
    "Job Finder is opening or working on this application. You can open its tab once it is ready.",
  );
  expect(opening.getAttribute("role")).toBe("status");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("updates tab counts while a saved answer is being edited, without moving the editor", async () => {
  applications.needsYou.remember({
    key: "notice",
    prompt: "What is your notice period?",
    answer: "Four weeks",
    scope: { country: "", siteOrigin: "" },
    input: "text",
    options: [],
  });
  show(SAVED_ROUTE);
  const answer = await screen.findByRole("textbox", {
    name: "What is your notice period?",
  });
  fireEvent.change(answer, { target: { value: "Six weeks" } });
  let task: ReturnType<typeof ask>;
  act(() => {
    task = ask(0, "travel", "Can you travel?", "boolean");
  });
  await screen.findByRole("button", { name: "All items 1" });
  act(() => {
    expect(ask(1, "travel", "Can you travel?", "boolean").id).toBe(task.id);
  });
  expect(screen.getByRole("button", { name: "All items 1" })).toBeTruthy();
  expect(
    screen.getByRole("textbox", { name: "What is your notice period?" }),
  ).toBe(answer);
  expect(answer).toHaveProperty("value", "Six weeks");
  act(() => {
    applications.needsYou.answer({
      id: task.id,
      answer: "Yes",
      remember: false,
    });
  });
  await screen.findByRole("button", { name: "All items 0" });
  expect(answer).toHaveProperty("value", "Six weeks");
});

it("opens on one kind of item from a link, and shows everything again on request", async () => {
  ask(0);
  const row = claimed[1]!;
  const signIn = applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "account",
    key: "account",
    scope: { siteOrigin: "https://jobs.example.test" },
    prompt: "Sign in to Example careers",
    kind: "sign_in",
    input: "text",
    options: [],
  });
  if (signIn.status !== "needs_you") throw new Error("Missing sign-in");
  show("/job-finder/actions?kind=sign_in");
  await screen.findByRole("button", { name: /^Sign in to Example careers/ });
  expect(
    screen.queryByRole("button", { name: /^What is your notice/ }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show everything" }));
  await screen.findByRole("button", { name: /^What is your notice/ });
});

it("a question's row names the company and role waiting on it, with the site beside", async () => {
  // Two applications wait on the same question; a third has its own.
  const row = claimed[0]!;
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "notice",
    key: "notice",
    scope: { siteOrigin: "https://www.jobs.example.test" },
    prompt: "What is your notice period?",
    kind: "question",
    input: "text",
    options: [],
  });
  const second = claimed[1]!;
  applications.needsYou.request({
    applicationId: second.id,
    attempt: second.attempt,
    fieldKey: "notice",
    key: "notice",
    scope: { siteOrigin: "https://www.jobs.example.test" },
    prompt: "What is your notice period?",
    kind: "question",
    input: "text",
    options: [],
  });
  show();
  expect(
    await screen.findByText(/^Employer \d · Engineer \d and 1 more$/u),
  ).toBeTruthy();
  expect(screen.getByText("jobs.example.test")).toBeTruthy();
  expect(screen.queryByText(/https:\/\//u)).toBeNull();
});

/** Job sites search could not read: two on one host, one elsewhere. */
function gatedSites() {
  const sites = createJobSitesStore(jobs);
  const access = createSourceAccessStore(jobs);
  const ids = [
    "https://scale-853.example.test/careers",
    "https://scale-853.example.test/jobs",
    "https://orbit.example.test/jobs",
  ].map((text) => {
    const id = sites.add({ text }).firstAddedId!;
    access.request(id, "Open the site and sign in, then Retry.");
    return id;
  });
  return ids;
}

it("lists application questions first, then one sign-in row per host under one group", async () => {
  const question = ask(0);
  gatedSites();
  show();
  const list = await screen.findByRole("list", { name: "Things needing you" });
  await within(list).findByText(question.prompt);
  const group = await screen.findByRole("button", {
    name: "2 job sites need you to sign in",
  });
  // A question holds up an application, so the sites start folded away.
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(within(list).queryByText(/^Sign in to /u)).toBeNull();
  fireEvent.click(group);
  const scale = await within(list).findByRole("button", {
    name: /Sign in to .*scale-853\.example\.test, 2 sign-ins/u,
  });
  expect(scale.textContent).toContain("Search couldn't read this site");
  expect(
    within(list).getByRole("button", { name: /orbit\.example\.test/u }),
  ).toBeTruthy();
  expect(list.querySelectorAll("[data-list-row-id]")).toHaveLength(3);
  // The question row comes before the sites.
  const order = [...list.querySelectorAll("[data-list-row-id]")].map((row) =>
    Number(row.getAttribute("data-list-row-id")),
  );
  expect(order[0]).toBe(question.id);
});

it("works through selected items: a question in place, then each site in the browser", async () => {
  const opened: number[] = [];
  const run = createNeedsYouCommandRunner(() => applications, {
    retry: () => Promise.resolve(),
    open: (id) => {
      opened.push(id);
      return Promise.resolve(true);
    },
    check: () => Promise.resolve(false),
  });
  const jobsRun = vi.fn((name: string) =>
    Promise.resolve(
      name === "retry_source"
        ? { search: { id: "search_1", state: "running" }, sources: [] }
        : { rows: [], nextCursor: null, total: 0 },
    ),
  );
  const command = vi.fn(() => Promise.resolve({}));
  Object.assign(window.nestor, {
    needsYou: { run },
    browser: { command },
    jobs: {
      run: jobsRun,
      onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
        jobs.onChange(listener),
      onSearchStatus: () => () => undefined,
    },
  });
  const question = ask(0);
  const [scaleCareers] = gatedSites();
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /^Select all / }),
  );
  // The shown question first; then every match, the folded sign-ins too.
  // Counted as the list shows them: scale-853's two sign-ins are one row,
  // so the advertised count is the work that starts.
  fireEvent.click(
    screen.getByRole("button", { name: "Select all 3 matching" }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Work through 3 / }));
  const walk = () =>
    document.querySelector("[data-needs-walk]")?.textContent ?? "";
  await waitFor(() => expect(walk()).toContain("1 of 3"));
  expect(
    document
      .querySelector("#list-detail")
      ?.getAttribute("data-needs-detail-id"),
  ).toBe(String(question.id));
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  await waitFor(() => expect(walk()).toContain("2 of 3"));
  expect(walk()).toContain("Signing in");
  await waitFor(() => expect(opened).toHaveLength(1));
  act(() => workThrough.doneWithSite());
  await waitFor(() => expect(walk()).toContain("3 of 3"));
  await waitFor(() => expect(opened).toHaveLength(2));
  expect(jobsRun).toHaveBeenCalledWith("retry_source", expect.anything());
  // Both scale-853 sources are checked together; its row says so.
  expect(
    jobsRun.mock.calls.filter(([name]) => name === "retry_source"),
  ).toHaveLength(2);
  fireEvent.click(
    await screen.findByRole("button", {
      name: /job sites need you to sign in/,
    }),
  );
  expect(await screen.findByText("Checking…")).toBeTruthy();
  // One of the host's two sites now reads: its row moves to the other site's
  // task and keeps the check it started under the first.
  act(() => {
    createSourceAccessStore(jobs).complete(scaleCareers!);
  });
  const scaleRow = await screen.findByRole("button", {
    name: /scale-853\.example\.test(?! · 2 sign-ins)/u,
  });
  expect(scaleRow.textContent).toContain("Checking…");
  act(() => workThrough.pause());
  await waitFor(() => expect(walk()).toContain("Paused at 3 of 3"));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(opened).toHaveLength(3));
  act(() => workThrough.doneWithSite());
  await waitFor(() => expect(walk()).toBe(""));
  expect(command).toHaveBeenCalledWith({ type: "minimize" });
});

it("lists filled forms under their own group, and says so when nothing is blocked", async () => {
  const listApplications = vi.fn(() =>
    Promise.resolve({
      rows: [
        {
          id: 31,
          jobId: 8,
          mode: "prepare_only",
          title: "Backend Engineer",
          company: "Lantern Services",
          location: "Remote",
          state: "ready",
          attempt: 1,
          queuedAt: "2026-10-27T09:00:00.000Z",
          updatedAt: "2026-10-27T09:05:00.000Z",
          submittedAt: null,
          error: null,
        },
      ],
      nextCursor: null,
    }),
  );
  const openApplication = vi.fn(() => Promise.resolve(true));
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications,
      openApplication,
      getApplicationDetails: () =>
        Promise.resolve({ application: { state: "ready" } }),
      applicationsForJobs: () => Promise.resolve([]),
      onApplicationsChange: () => () => undefined,
    },
    tracker: {
      run: () => Promise.reject(new Error("Not in this test")),
      exportCsv: vi.fn(),
    },
  });
  show();
  expect(
    await screen.findByText(
      "Nothing is blocked. 1 application is filled in and waiting for your Send, listed below.",
      { exact: false },
    ),
  ).toBeTruthy();
  // Count forms alongside tasks, including when the task list is empty.
  expect(screen.getByText("Ready to send · 1")).toBeTruthy();
  expect(screen.getByText("1 item · 1 ready to send")).toBeTruthy();
  expect(screen.getByRole("button", { name: "All items 1" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review and send" }));
  await waitFor(() => expect(openApplication).toHaveBeenCalledWith({ id: 31 }));
  openApplication.mockClear();
  // A question appears alongside the existing form.
  act(() => {
    ask(0);
  });
  await screen.findByText("What is your notice period?");
  expect(screen.getByText("Ready to send · 1")).toBeTruthy();
  expect(screen.getByText("2 items · 1 ready to send")).toBeTruthy();
  expect(screen.queryByText(/Nothing is blocked/)).toBeNull();
});

it("shows the Ready form it picks in the details, never the item picked before it", async () => {
  // R10: picking a Ready form opened the browser but left Task details on
  // another application's CAPTCHA item.
  ask(0, "notice", "What is your notice period?");
  const readyApplication = claimed[2]!;
  jobs
    .sql("UPDATE applications SET state = 'ready' WHERE id = ?")
    .run(readyApplication.id);
  const openApplication = vi.fn(() =>
    Promise.resolve({ opened: true, retained: true }),
  );
  const tracker = createTrackerCommandRunner(jobs);
  const getApplicationDetails = vi.fn(({ id }: { id: number }) =>
    Promise.resolve({
      application: applications.getApplication(id)!,
      summary: null,
      detail: null,
      resumeFileName: null,
      reviewCard: null,
      receipt: null,
    } satisfies ApplicationDetails),
  );
  Object.assign(window.nestor, {
    tracker: { run: tracker, exportCsv: vi.fn() },
    jobFinder: {
      listApplications: (input: { state?: "ready" }) =>
        Promise.resolve(applications.listApplications(input)),
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
      getApplicationDetails,
      openApplication,
      onApplicationsChange: () => () => undefined,
    },
  });
  show();
  // The question is picked first, as the list's first item.
  const pane = () => document.getElementById("list-detail")!;
  await waitFor(() =>
    expect(pane().textContent).toContain("What is your notice period?"),
  );
  const ready = await screen.findByRole("button", {
    name: /Engineer 2.*Employer 2/,
  });
  expect(getApplicationDetails).not.toHaveBeenCalledWith({
    id: readyApplication.id,
  });
  fireEvent.click(ready);
  // The details are the Ready form's, with its own Send and Open.
  await waitFor(() => expect(pane().textContent).toContain("Engineer 2"));
  await waitFor(() =>
    expect(getApplicationDetails).toHaveBeenCalledWith({
      id: readyApplication.id,
    }),
  );
  expect(pane().textContent).not.toContain("What is your notice period?");
  expect(
    within(pane()).getByRole("button", { name: /Open application/ }),
  ).toBeTruthy();
  expect(
    document
      .querySelector(`[data-ready-application-id="${readyApplication.id}"]`)
      ?.getAttribute("data-selected"),
  ).toBe("true");
  // Picking it only shows it; opening the form is the person's next step.
  expect(openApplication).not.toHaveBeenCalled();
  // Picking the question again brings its details back.
  fireEvent.click(
    screen.getByRole("button", { name: /What is your notice period\?/ }),
  );
  await waitFor(() =>
    expect(pane().textContent).toContain("What is your notice period?"),
  );
  expect(
    document
      .querySelector(`[data-ready-application-id="${readyApplication.id}"]`)
      ?.getAttribute("data-selected"),
  ).toBe("false");
});

it("says why a Send for me form waits for the person's Send", async () => {
  const reason =
    "Send for me filled this form but could not confirm it was ready to send, so it waits for you. Review it and press Send.";
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: vi.fn(() =>
        Promise.resolve({
          rows: [
            {
              id: 32,
              jobId: 9,
              mode: "autonomous_submit",
              title: "Software Developer",
              company: "Harbor Works",
              location: "Remote",
              state: "ready",
              attempt: 2,
              queuedAt: "2026-10-27T09:00:00.000Z",
              updatedAt: "2026-10-27T09:05:00.000Z",
              submittedAt: null,
              error: reason,
            },
          ],
          nextCursor: null,
        }),
      ),
      openApplication: vi.fn(() =>
        Promise.resolve({ opened: true, retained: true }),
      ),
    },
  });
  show();
  expect(await screen.findByText(reason)).toBeTruthy();
  expect(screen.queryByText("Filled in. Review it and send.")).toBeNull();
});

it("excludes legacy declined ready rows from the Ready to send group", async () => {
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: vi.fn(() =>
        Promise.resolve({
          rows: [
            {
              id: 41,
              jobId: 101,
              mode: "autonomous_submit",
              title: "Senior Frontend Engineer",
              company: "Jane",
              location: "Canada",
              state: "ready",
              attempt: 1,
              queuedAt: "2026-12-01T09:00:00.000Z",
              updatedAt: "2026-12-01T09:05:00.000Z",
              submittedAt: null,
              error:
                "The model finished without sending: Jane requires Canadian residence.",
            },
            {
              id: 42,
              jobId: 102,
              mode: "prepare_only",
              title: "Product Engineer",
              company: "Kobold",
              location: "Remote",
              state: "ready",
              attempt: 1,
              queuedAt: "2026-12-01T09:00:00.000Z",
              updatedAt: "2026-12-01T09:05:00.000Z",
              submittedAt: null,
              error: "Did not apply: requires fluent German.",
            },
            {
              id: 43,
              jobId: 103,
              mode: "prepare_only",
              title: "Platform Engineer",
              company: "Lantern Services",
              location: "Remote",
              state: "ready",
              attempt: 1,
              queuedAt: "2026-12-01T09:00:00.000Z",
              updatedAt: "2026-12-01T09:05:00.000Z",
              submittedAt: null,
              error: null,
            },
          ],
          nextCursor: null,
        }),
      ),
      getApplicationDetails: vi.fn(({ id }: { id: number }) =>
        Promise.resolve({
          application: {
            id,
            jobId: id + 60,
            mode: "prepare_only",
            title: "Platform Engineer",
            company: "Lantern Services",
            location: "Remote",
            state: "ready",
            attempt: 1,
            queuedAt: "2026-12-01T09:00:00.000Z",
            updatedAt: "2026-12-01T09:05:00.000Z",
            submittedAt: null,
            error: null,
          },
          summary: "Filled form",
          detail: null,
          resumeFileName: "resume.pdf",
          reviewCard: {
            siteLabel: "Lantern",
            pageUrl: "https://lantern.example/apply",
            preparedAt: "2026-12-01T09:05:00.000Z",
            answers: [
              {
                question: "Email",
                answer: "person@example.com",
                source: "Profile",
                sourceId: "profile.email",
                written: false,
                groundedIn: [],
              },
            ],
            attachments: [],
            letter: null,
            waitingOnYou: [],
            intermediateSaved: false,
          },
          receipt: null,
        }),
      ),
      openApplication: vi.fn(() =>
        Promise.resolve({ opened: true, retained: true }),
      ),
    },
  });
  show();
  expect(await screen.findByText("Ready to send · 1")).toBeTruthy();
  expect(screen.getByText("Platform Engineer")).toBeTruthy();
  expect(screen.queryByText("Senior Frontend Engineer")).toBeNull();
  expect(screen.queryByText("Product Engineer")).toBeNull();
});

it.each([
  {
    check: "answer_grounding",
    detail: "The saved salary is in another currency than the form asks.",
    lead: "An answer was found, but the check before sending could not confirm it fits.",
  },
  {
    check: "question_classification",
    detail: "The question could not be read after three tries.",
    lead: "Nestor could not read this question, so it could not check your profile or saved answers.",
  },
])("explains a recorded $check reason", async ({ check, detail, lead }) => {
  const row = claimed[0]!;
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "salary",
    key: "salary",
    scope: {},
    prompt: "What salary do you expect?",
    kind: "question",
    input: "text",
    options: [],
    askReason: {
      kind: "source_rejected",
      check,
      detail,
    },
  });
  show();
  // The question is the pane's title; why it is asked shows under it, and
  // what Nestor saw opens on demand.
  expect(
    await screen.findByRole("heading", { name: "What salary do you expect?" }),
  ).toBeTruthy();
  expect(screen.getByText(lead)).toBeTruthy();
  fireEvent.click(screen.getByText("What Nestor saw"));
  expect(screen.getByText(detail)).toBeTruthy();
});

it("counts a site's sign-ins past one page as the one row Work through starts", async () => {
  ask(0);
  const sites = createJobSitesStore(jobs);
  const access = createSourceAccessStore(jobs);
  // 51 sign-ins on one host: more than one 50-row page.
  for (let index = 0; index < 51; index += 1) {
    const id = sites.add({
      text: `https://many.example.test/board-${index}`,
    }).firstAddedId!;
    access.request(id, "Open the site and sign in, then Retry.");
  }
  show();
  // The folded group reads every page: one site, not 51 and not two.
  await screen.findByRole("button", {
    name: "1 job site needs you to sign in",
  });
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /^Select all / }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Select all 2 matching" }),
  );
  expect(
    screen.getByRole("button", { name: /^Work through 2 selected items/ }),
  ).toBeTruthy();
});

it("says it couldn't count when a later site page fails, and starts the right number after Try again", async () => {
  ask(0);
  const sites = createJobSitesStore(jobs);
  const access = createSourceAccessStore(jobs);
  for (let index = 0; index < 51; index += 1) {
    const id = sites.add({
      text: `https://many.example.test/board-${index}`,
    }).firstAddedId!;
    access.request(id, "Open the site and sign in, then Retry.");
  }
  const { run } = window.nestor.needsYou as {
    run: (name: string, input: unknown) => Promise<unknown>;
  };
  let failLaterPage = true;
  window.nestor.needsYou.run = ((name: string, input: unknown) => {
    const request = input as { group?: string; after?: number } | undefined;
    return failLaterPage &&
      name === "list_needs_you" &&
      request?.group === "sites" &&
      (request.after ?? 0) > 0
      ? Promise.reject(new Error("The job store could not be read"))
      : run(name, input);
  }) as typeof window.nestor.needsYou.run;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  // The merged count is unknown: no raw number is promised.
  fireEvent.click(
    await screen.findByRole("button", { name: "Select all matching" }),
  );
  await screen.findByText("Couldn’t count");
  expect(screen.queryByRole("button", { name: /^Work through/ })).toBeNull();
  failLaterPage = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  // One question and one merged site: what the bar says is what starts.
  expect(
    await screen.findByRole("button", {
      name: /^Work through 2 selected items/,
    }),
  ).toBeTruthy();
  expect(screen.getByText("2 selected")).toBeTruthy();
});

it("recovers its counts with the list on Try again: no all-clear above waiting items", async () => {
  const question = ask(0);
  const { run } = window.nestor.needsYou as {
    run: (name: string, input: unknown) => Promise<unknown>;
  };
  let refuse = true;
  window.nestor.needsYou.run = ((name: string, input: unknown) =>
    refuse && (name === "needs_you_counts" || name === "list_needs_you")
      ? Promise.reject(new Error("The job store could not be read"))
      : run(name, input)) as typeof window.nestor.needsYou.run;
  show();
  await screen.findByText("Couldn’t read things needing you");
  expect(screen.queryByText("Nothing needs you")).toBeNull();
  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const list = await screen.findByRole("list", { name: "Things needing you" });
  await within(list).findByText(question.prompt);
  await screen.findByText("1 item needs you");
  expect(screen.queryByText("Nothing needs you")).toBeNull();
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "All items 1" })
        .getAttribute("aria-pressed") ?? "present",
    ).toBeTruthy(),
  );
});

// W131 fresh install: the AI account's card is the only thing waiting. The
// list under it said "You're all caught up" beside "1 item needs you", and
// the card stayed after the account answered again, because the store
// dropped the account's stage-less change before it reached the screen.
it("keeps the AI account's card live through the store and says nothing else waits", async () => {
  // Synthetic: no real service or account.
  let needs = [
    {
      id: "0123456789abcdef",
      provider: "https://model.example.test",
      reason: "funding" as const,
      owner: "person" as const,
      providerMessage: "Insufficient balance.",
      actionUrl: null,
      since: "2026-11-28T16:50:12.000Z",
    },
  ];
  Object.assign(window.nestor.needsYou, {
    aiAccount: {
      list: vi.fn(() => Promise.resolve(needs)),
      open: vi.fn(() => Promise.resolve(true)),
      check: vi.fn(() => Promise.resolve(true)),
    },
  });
  show();
  expect(
    await screen.findByRole("heading", { name: "Top up your AI account" }),
  ).toBeTruthy();
  await screen.findByText("1 item needs you");
  expect(screen.getByText("Nothing else needs you")).toBeTruthy();
  expect(screen.queryByText("You're all caught up")).toBeNull();

  // The account answers again: main announces it through the store.
  needs = [];
  act(() =>
    jobs.notify({ cause: "ai_account", stages: [], ids: [], searchId: null }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: "Top up your AI account" }),
    ).toBeNull(),
  );
  expect(await screen.findByText("You're all caught up")).toBeTruthy();
});

// A finished job site setup left the person a step: one item in All items,
// apart from application tasks, with a way to that site's card.
it("lists a job site setup step once in All items and says nothing else waits", async () => {
  const { run } = window.nestor.needsYou as {
    run: (name: string, input: unknown) => Promise<unknown>;
  };
  const step = {
    siteId: 42,
    label: "Board B",
    kind: "details" as const,
    instruction: "Add your national ID on the site; it isn't in your profile.",
    reportedAt: "2026-12-14T09:05:00.000Z",
  };
  window.nestor.needsYou.run = (async (name: string, input: unknown) => {
    const value = await run(name, input);
    if (name === "needs_you_counts")
      return { ...(value as object), siteProfileSteps: [step] };
    if (name === "list_needs_you")
      return {
        ...(value as { counts: object }),
        counts: {
          ...(value as { counts: object }).counts,
          siteProfileSteps: [step],
        },
      };
    return value;
  }) as typeof window.nestor.needsYou.run;
  show();
  expect(
    await screen.findByRole("heading", { name: "A job site setup needs you" }),
  ).toBeTruthy();
  await screen.findByText("1 item needs you");
  expect(screen.getByRole("button", { name: "All items 1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Workbench 1" })).toBeTruthy();
  expect(screen.getByText(step.instruction)).toBeTruthy();
  // Named as the site's card names it, not as a generic form field.
  const item = document.querySelector('[data-site-profile-step="42"]')!;
  expect(item.textContent).toContain("Board B · Your step needed");
  expect(item.textContent).not.toContain("Add details");
  expect(screen.getByText("Nothing else needs you")).toBeTruthy();
  expect(screen.queryByText("You're all caught up")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Open Board B in Job sites" }),
  ).toBeTruthy();
});

it("renders multi-sentence CAPTCHA handoff instructions once and keeps Open in browser beside Check again", async () => {
  const handoff =
    "A CAPTCHA challenge on Firstup's Greenhouse page stopped submission after Nestor filled the form. Open the page in Nestor's browser, solve the CAPTCHA, and confirm the form is ready. Then press Check again.";
  applications.needsYou.request({
    applicationId: claimed[0]!.id,
    attempt: claimed[0]!.attempt,
    fieldKey: "site_access",
    key: "captcha:firstup",
    kind: "captcha",
    scope: { siteOrigin: "https://job-boards.greenhouse.io" },
    prompt: handoff,
    input: "text",
    options: [],
  });
  Object.assign(window.nestor, {
    jobFinder: {
      getApplicationDetails: ({ id }: { id: number }) => recordOf(id, null),
    },
  });
  show();
  const line = await leadLine();
  expect(line).toBe(
    "ACTION NEEDED — job-boards.greenhouse.io: Complete the CAPTCHA in the browser, then press “Check again”. Done so far: nothing is recorded on the form yet. Sent: no application send recorded.",
  );
  expect(line).not.toContain(handoff);
  const pane = document.getElementById("list-detail")!;
  // Verbatim handoff paragraph appears strictly once across the entire pane.
  expect(pane.textContent?.split(handoff)).toHaveLength(2);
  const openBtn = within(pane).getByRole("button", { name: "Open in browser" });
  const checkBtn = within(pane).getByRole("button", { name: "Check again" });
  expect(openBtn.parentElement).toBe(checkBtn.parentElement);
  expect(pane.textContent).toContain(
    "Open the application in Nestor’s browser to complete the CAPTCHA, then press Check again.",
  );
  expect(pane.textContent?.toLowerCase()).not.toContain("answer sheet");
});

it("shows verification status (not sign-in copy) while rechecking a CAPTCHA card", async () => {
  const row = claimed[0]!;
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "site_access",
    key: "captcha:harbor",
    kind: "captcha",
    scope: { siteOrigin: "https://ats.example.test" },
    prompt:
      "Complete the CAPTCHA on Harbor's form in Nestor's browser, then press Check again.",
    input: "text",
    options: [],
  });
  const run = createNeedsYouCommandRunner(() => applications, {
    retry: async () => {},
    open: () => Promise.resolve(false),
    check: () => {
      jobs
        .sql("UPDATE applications SET state='running' WHERE id=?")
        .run(row.id);
      return Promise.resolve(false);
    },
  });
  Object.assign(window.nestor, {
    needsYou: { run },
    jobFinder: {
      getApplicationDetails: ({ id }: { id: number }) => recordOf(id, null),
    },
  });
  show();
  const checkBtn = await screen.findByRole("button", {
    name: "Check again",
  });
  fireEvent.click(checkBtn);
  const checking = await screen.findByText(
    "Job Finder is checking the application page. This item stays until verification is complete.",
  );
  expect(checking.getAttribute("role")).toBe("status");
  expect(document.getElementById("list-detail")?.textContent).not.toContain(
    "browser sign-in",
  );
});

it("displays the full actionable employer form URL on in-Nestor CAPTCHA cards and supports pre-fix reviewCard fallback", async () => {
  const row = claimed[0]!;
  const fullFormUrl =
    "https://careers.example.test/apply/98765/backend-engineer?source=board";
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "site_access",
    key: "captcha:full-url",
    kind: "captcha",
    scope: { siteOrigin: "https://careers.example.test" },
    pageUrl: fullFormUrl,
    prompt:
      "Form fields and CV are ready; solve the reCAPTCHA on the open tab and press Check again.",
    input: "text",
    options: [],
  });
  const open = vi.fn(() => Promise.resolve(true));
  const writeClipboardText = vi.fn(() => Promise.resolve());
  const run = createNeedsYouCommandRunner(() => applications, {
    retry: async () => {},
    open,
    check: () => Promise.resolve(false),
  });
  Object.assign(window.nestor, {
    needsYou: { run },
    jobFinder: {
      getApplicationDetails: ({ id }: { id: number }) => recordOf(id, null),
      writeClipboardText,
    },
  });
  show();

  const urlLink = await screen.findByRole("button", { name: fullFormUrl });
  const pane = document.getElementById("list-detail")!;
  expect(pane.querySelector("[data-captcha-form-url]")?.textContent).toContain(
    fullFormUrl,
  );
  expect(pane.textContent?.toLowerCase()).not.toContain("answer sheet");
  const openBtn = within(pane).getByRole("button", { name: "Open in browser" });
  const checkBtn = within(pane).getByRole("button", { name: "Check again" });
  expect(openBtn.parentElement).toBe(checkBtn.parentElement);

  fireEvent.click(urlLink);
  await waitFor(() => expect(open).toHaveBeenCalledOnce());

  const copyBtn = within(pane).getByRole("button", {
    name: "Copy employer form URL",
  });
  fireEvent.click(copyBtn);
  await waitFor(() =>
    expect(writeClipboardText).toHaveBeenCalledWith(fullFormUrl),
  );
});

it("falls back to same-origin reviewCard.pageUrl for legacy CAPTCHA cards saved without task.pageUrl", async () => {
  const row = claimed[0]!;
  const fullFormUrl =
    "https://careers.example.test/apply/legacy-493/dotnet-developer?source=LILI";
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "site_access",
    key: "captcha:legacy-null-page-url",
    kind: "captcha",
    scope: { siteOrigin: "https://careers.example.test" },
    prompt:
      "Everything on the form is filled; complete the reCAPTCHA on the open tab.",
    input: "text",
    options: [],
  });
  Object.assign(window.nestor, {
    jobFinder: {
      getApplicationDetails: ({ id }: { id: number }) =>
        recordOf(id, {
          siteLabel: "Example Corp",
          pageUrl: fullFormUrl,
          answers: [],
          attachments: [],
          intermediateSaved: false,
          letter: null,
          waitingOnYou: [],
          preparedAt: new Date().toISOString(),
        }),
    },
  });
  show();

  const urlLink = await screen.findByRole("button", { name: fullFormUrl });
  expect(urlLink.getAttribute("data-captcha-form-link")).toBe(fullFormUrl);
});

it("groups historical send checks by application and keeps stopped and closed rows visible", async () => {
  const rows = [
    { ...claimed[0]!, state: "stopped", uncertainSendCount: 1 },
    { ...claimed[1]!, state: "closed", uncertainSendCount: 3 },
  ];
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: ({ state }: { state: string }) =>
        Promise.resolve({
          rows: state === "uncertain" ? rows : [],
          nextCursor: null,
        }),
    },
  });
  show();
  const card = await screen.findByRole("region", {
    name: "Check uncertain sends",
  });
  expect(
    within(card).getByText("Check uncertain sends (4 across 2 applications)"),
  ).toBeTruthy();
  expect(within(card).getByText("Stopped · 1 unconfirmed send")).toBeTruthy();
  expect(
    within(card).getByText("Posting closed · 3 unconfirmed sends"),
  ).toBeTruthy();
  expect(
    within(card).getAllByRole("button", { name: "Open in Applications" }),
  ).toHaveLength(2);
});

it("surfaces unsettled uncertain sends in Needs you and settles them without resending", async () => {
  const uncertainRows = [
    {
      id: 81,
      jobId: 401,
      mode: "autonomous_submit" as const,
      title: "Senior Frontend Engineer",
      company: "Northstar Labs",
      location: "Remote",
      state: "uncertain" as const,
      attempt: 1,
      queuedAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:05:00.000Z",
      submittedAt: null,
      error: "Send was pressed without site confirmation.",
    },
    {
      id: 82,
      jobId: 402,
      mode: "autonomous_submit" as const,
      title: "Staff Platform Engineer",
      company: "Harbor Systems",
      location: "Berlin",
      state: "uncertain" as const,
      attempt: 2,
      queuedAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:05:00.000Z",
      submittedAt: null,
      error: null,
    },
  ];
  let remaining = [...uncertainRows];
  const listApplications = vi.fn((query?: { state?: string; limit?: number }) =>
    Promise.resolve({
      rows: query?.state === "uncertain" ? remaining : [],
      nextCursor: null,
    }),
  );
  const resolveUncertainSend = vi.fn(
    ({ id }: { id: number; sent: boolean }) => {
      remaining = remaining.filter((row) => row.id !== id);
      return Promise.resolve(true);
    },
  );
  const sendApplication = vi.fn(() => Promise.resolve(true));
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications,
      resolveUncertainSend,
      sendApplication,
    },
  });
  show();

  const card = await screen.findByRole("region", {
    name: "Check uncertain sends",
  });
  expect(listApplications).toHaveBeenCalledWith({
    state: "uncertain",
    limit: 20,
  });
  expect(within(card).getByText("Check uncertain sends (2)")).toBeTruthy();
  expect(
    within(card).getByText("Northstar Labs · Senior Frontend Engineer"),
  ).toBeTruthy();
  expect(
    within(card).getByText("Harbor Systems · Staff Platform Engineer"),
  ).toBeTruthy();
  expect(screen.getByText("Nothing else needs you")).toBeTruthy();
  expect(screen.queryByText("You're all caught up")).toBeNull();

  const firstItem = card.querySelector('[data-uncertain-application-id="81"]')!;
  expect(
    within(firstItem as HTMLElement).getByRole("button", {
      name: "Open in Applications",
    }),
  ).toBeTruthy();
  fireEvent.click(
    within(firstItem as HTMLElement).getByRole("button", { name: "Sent" }),
  );
  await waitFor(() =>
    expect(resolveUncertainSend).toHaveBeenCalledWith({ id: 81, sent: true }),
  );
  await waitFor(() =>
    expect(
      within(card).queryByText("Northstar Labs · Senior Frontend Engineer"),
    ).toBeNull(),
  );

  const secondItem = card.querySelector(
    '[data-uncertain-application-id="82"]',
  )!;
  fireEvent.click(
    within(secondItem as HTMLElement).getByRole("button", { name: "Not sent" }),
  );
  await waitFor(() =>
    expect(resolveUncertainSend).toHaveBeenCalledWith({ id: 82, sent: false }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Check uncertain sends" }),
    ).toBeNull(),
  );
  expect(sendApplication).not.toHaveBeenCalled();
});

it("renders 5 uncertain sends without max-h-40 clipping and supports Check with AI and Check all with AI", async () => {
  const rows = [
    { id: 91, jobId: 591, company: "Acme", title: "Frontend Engineer" },
    { id: 92, jobId: 592, company: "Beta", title: "Fullstack Engineer" },
    { id: 93, jobId: 593, company: "Gamma", title: "Staff Engineer" },
    { id: 94, jobId: 594, company: "Lodgify", title: "Senior React Engineer" },
    { id: 95, jobId: 595, company: "epilot", title: "Principal Engineer" },
  ].map((entry) => ({
    ...entry,
    mode: "autonomous_submit" as const,
    location: "Remote",
    state: "uncertain" as const,
    attempt: 1,
    queuedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:05:00.000Z",
    submittedAt: null,
    error: null,
  }));
  let remaining = [...rows];
  const listApplications = vi.fn((query?: { state?: string; limit?: number }) =>
    Promise.resolve({
      rows: query?.state === "uncertain" ? remaining : [],
      nextCursor: null,
    }),
  );
  const checkUncertainSend = vi.fn(({ id }: { id: number }) => {
    if (id === 94) {
      remaining = remaining.filter((row) => row.id !== id);
      return Promise.resolve({
        checked: true,
        state: "submitted" as const,
        outcome: "submitted" as const,
        summary: "Found Lodgify confirmation email in Gmail.",
      });
    }
    if (id === 95) {
      return Promise.resolve({
        checked: true,
        state: "uncertain" as const,
        outcome: "outcome_uncertain" as const,
        summary: "No confirmation email found for epilot yet.",
      });
    }
    remaining = remaining.filter((row) => row.id !== id);
    return Promise.resolve({
      checked: true,
      state: "failed" as const,
      outcome: "not_submitted" as const,
      summary: "Portal shows unsubmitted draft.",
    });
  });
  const sendApplication = vi.fn(() => Promise.resolve(true));
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications,
      resolveUncertainSend: vi.fn(() => Promise.resolve(true)),
      checkUncertainSend,
      sendApplication,
    },
  });
  show();

  const card = await screen.findByRole("region", {
    name: "Check uncertain sends",
  });
  expect(within(card).getByText("Check uncertain sends (5)")).toBeTruthy();
  const list = card.querySelector<HTMLElement>("[data-uncertain-list]")!;
  expect(list.className).not.toContain("max-h-40");
  expect(list.className).toContain("flex-col");
  expect(list.className).toContain("overflow-y-auto");
  expect(card.querySelectorAll("[data-uncertain-application-id]")).toHaveLength(
    5,
  );
  expect(
    within(card).getByText("Lodgify · Senior React Engineer"),
  ).toBeTruthy();
  expect(within(card).getByText("epilot · Principal Engineer")).toBeTruthy();

  // Check single row (Lodgify) -> confirmed sent and removed.
  const lodgifyItem = card.querySelector<HTMLElement>(
    '[data-uncertain-application-id="94"]',
  )!;
  expect(lodgifyItem.className).toContain("shrink-0");
  fireEvent.click(
    within(lodgifyItem).getByRole("button", { name: "Check with AI" }),
  );
  await waitFor(() =>
    expect(checkUncertainSend).toHaveBeenCalledWith({ id: 94 }),
  );
  await waitFor(() =>
    expect(
      within(card).queryByText("Lodgify · Senior React Engineer"),
    ).toBeNull(),
  );

  // Check all remaining 4 rows -> 3 settled as not_submitted, epilot stays with inline finding.
  fireEvent.click(
    within(card).getByRole("button", { name: "Check all with AI" }),
  );
  await waitFor(() => expect(checkUncertainSend).toHaveBeenCalledTimes(5));
  await waitFor(() =>
    expect(
      within(card).getByText("No confirmation email found for epilot yet."),
    ).toBeTruthy(),
  );
  expect(within(card).getByText("Check uncertain sends (1)")).toBeTruthy();
  expect(sendApplication).not.toHaveBeenCalled();
});

it("shows employer grouping pills and filters unresolved tasks by ?employer=", async () => {
  const { added } = jobs.saveFoundJobs({
    searchId: "employer-group-ui",
    jobs: [
      {
        title: "Staff Engineer",
        company: "OpenAI",
        location: "London",
        workModes: ["hybrid"],
        url: "https://jobs.example.test/oai-1",
        applyUrl: "https://jobs.ashbyhq.com/openai/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "oai-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "OpenAI role",
      },
      {
        title: "Kernel Engineer",
        company: "Canonical",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/can-1",
        applyUrl: "https://boards.greenhouse.io/canonical/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "can-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Canonical role",
      },
    ],
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  const appA = applications.claimNext()!;
  const appB = applications.claimNext()!;
  const openAiApp = appA.jobId === added[0] ? appA : appB;
  const canonicalApp = appA.jobId === added[1] ? appA : appB;

  applications.needsYou.request(
    {
      applicationId: openAiApp.id,
      attempt: openAiApp.attempt,
      fieldKey: "london_days",
      kind: "question",
      key: "oai_london_days",
      scope: { siteOrigin: "https://jobs.ashbyhq.com" },
      prompt: "Can you commit to three days per week in London?",
      input: "boolean",
      options: [],
      reusePrompt: true,
    },
    { reuseAnswers: false },
  );
  applications.needsYou.request(
    {
      applicationId: canonicalApp.id,
      attempt: canonicalApp.attempt,
      fieldKey: "math_grade",
      kind: "question",
      key: "can_math_grade",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "What was your high school mathematics grade?",
      input: "text",
      options: [],
      reusePrompt: true,
    },
    { reuseAnswers: false },
  );

  show("/job-finder/actions?employer=OpenAI");

  const openAiPill = await screen.findByRole("button", {
    name: "OpenAI · 1 step",
  });
  expect(openAiPill.getAttribute("aria-pressed")).toBe("true");
  expect(
    await screen.findByRole("button", {
      name: /Can you commit to three days per week in London\?/u,
    }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", {
      name: /What was your high school mathematics grade\?/u,
    }),
  ).toBeNull();

  // Clicking All employers reveals Canonical's card too.
  fireEvent.click(screen.getByRole("button", { name: "All employers" }));
  expect(
    await screen.findByRole("button", {
      name: /What was your high school mathematics grade\?/u,
    }),
  ).toBeTruthy();
});

// ── Workbench ─────────────────────────────────────────────────────────────

function useWorkbench() {
  const startApplying = vi.fn(() => Promise.resolve());
  Object.assign(window.nestor.needsYou, {
    triage: createNeedsYouTriageRunner({
      store: () => applications,
      startApplying,
    }),
  });
  return startApplying;
}

function request(
  index: number,
  overrides: Partial<Parameters<ApplicationStore["needsYou"]["request"]>[0]>,
) {
  const row = claimed[index]!;
  const result = applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: overrides.key ?? "notice",
    key: "notice",
    scope: {},
    prompt: "What is your notice period?",
    kind: "question",
    input: "text",
    options: [],
    ...overrides,
  });
  if (result.status !== "needs_you") throw new Error("Missing item");
  return result.task;
}

it("shows an earlier one-role answer from the same employer and fills it in only for the person to save", async () => {
  useWorkbench();
  const [first, second] = claimed;
  jobs.sql("UPDATE jobs SET company=? WHERE id=?").run("Larkspur, Inc.", first!.jobId);
  jobs.sql("UPDATE jobs SET company=? WHERE id=?").run("Larkspur Inc", second!.jobId);
  const choices = [
    "I'd like to work as an independent contractor. That's what I'm looking for!",
    "I'd like to learn more about the contractor conditions, I might consider it.",
    "I'd only proceed for roles under an employment contract.",
  ];
  const scope = { siteOrigin: "https://jobs.example.test" };
  const memory = applications.needsYou;
  const earlier = request(0, {
    key: "contract-first",
    prompt: "How do you feel about joining Larkspur as an independent contractor?",
    input: "choice",
    options: choices,
    scope,
  });
  memory.answer({ id: earlier.id, answer: choices[1]!, remember: false });
  const later = request(1, {
    key: "contract-again",
    prompt: "This job is hired as an independent contractor. Which option matches how you want to proceed?",
    input: "choice",
    options: choices,
    scope,
  });
  show("/job-finder/actions");
  const line = await screen.findByText(
    /^Previously answered for Larkspur, Inc\. — Engineer 0 on .+ \(one role only\):$/u,
  );
  const entry = within(line.closest("li")!);
  expect(entry.getByText(choices[1]!)).toBeTruthy();
  expect(entry.getByText(`Asked: ${earlier.prompt}`)).toBeTruthy();
  fireEvent.click(entry.getByRole("button", { name: "Use this answer" }));
  // Filled in, not sent: the question stays open until the person saves.
  const card = within(screen.getByRole("article", { name: later.prompt }));
  await waitFor(() =>
    expect(
      card.getByRole("button", { name: choices[1]! }).getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(memory.triage().total).toBe(1);
  expect(jobs.sql("SELECT resolved_at FROM needs_you WHERE id=?").get(later.id)).toEqual({
    resolved_at: null,
  });
  fireEvent.click(card.getByRole("button", { name: "Save answer" }));
  await waitFor(() => expect(memory.triage().total).toBe(0));
  expect(jobs.sql("SELECT answer FROM needs_you WHERE id=?").get(later.id)).toEqual({
    answer: choices[1],
  });
  // The earlier role's answer itself was never widened or saved for reuse.
  expect(memory.listAnswers({}).total).toBe(0);
  expect(jobs.sql("SELECT answer_scope FROM needs_you WHERE id=?").get(earlier.id)).toEqual({
    answer_scope: null,
  });
});

it("shows one employer question for four paraphrases across twenty roles and saves only checked roles", async () => {
  const formText = "Can you attend international team meetings several times each year?";
  claimed = claimJobs(20, "Fictional");
  const leads = new Map<number, number>();
  for (const [i, row] of claimed.entries()) {
    const group = i < 16 ? 0 : i < 18 ? 1 : i - 16;
    const key = `meetings-${group}`;
    const known = leads.get(group);
    const task = request(i, {
      key,
      prompt: ["Can you travel for events?", "Can you attend team events?", "Can you join team meetings?", "Available for team travel?"][group]!,
      input: "boolean",
      options: ["Yes", "No"],
      scope: { siteOrigin: "https://jobs.example.test" },
      answerScope: "employer",
      ...(known ? { existingQuestionId: known } : {}),
    });
    leads.set(group, task.id);
    // Older attempts saved a different eligibility fingerprint for every
    // field, even on the same travel question with no country or job scope.
    if (group >= 2) {
      jobs.sql("UPDATE application_needs_you SET question_context_json=NULL WHERE task_id=?").run(task.id);
      jobs.sql("UPDATE needs_you SET ask_reason_json=? WHERE id=?").run(JSON.stringify({
        kind: "no_source", detail: "Can the person commit to team travel?",
        eligibilityContext: {
          country: null, jobId: null, kind: "visa_sponsorship", fingerprint: String(group).repeat(64),
        },
      }), task.id);
    }
    jobs.sql(`INSERT INTO application_details
      (application_id,attempt,resume_artifact_json,profile_digest,execution_json)
      VALUES (?,?,'{}','test',?)`).run(row.id, row.attempt, JSON.stringify({
        questions: [i >= 1 && i <= 3
          ? { id: key, existingQuestionId: known, prompt: i === 2 ? formText + " — Select..." : formText }
          : { id: key, description: formText }],
      }));
  }
  const memory = applications.needsYou;
  expect(memory.counts()).toMatchObject({ question: 4, cards: 1, blocked: 20 });
  expect(memory.triage().relatedChoices).toEqual([
    { formText, sharedCard: true, taskIds: [...leads.values()] },
  ]);
  const setScope = jobs.sql(`UPDATE needs_you SET ask_reason_json =
    json_set(ask_reason_json, '$.eligibilityContext.country', ?, '$.eligibilityContext.jobId', ?)
    WHERE id=?`);
  const scopedId = leads.get(3)!;
  setScope.run("FR", null, scopedId);
  expect(memory.counts()).toMatchObject({ cards: 2, blocked: 20 });
  setScope.run(null, claimed[19]!.jobId, scopedId);
  expect(memory.counts()).toMatchObject({ cards: 2, blocked: 20 });
  setScope.run(null, null, scopedId);
  // A conflicting field inside one task leaves that task separate.
  const conflict = claimed[9]!;
  const setDescription = jobs.sql(
    "UPDATE application_details SET execution_json=json_set(execution_json, '$.questions[0].description', ?) WHERE application_id=?",
  );
  setDescription.run("Can you relocate for work?", conflict.id);
  expect(memory.counts()).toMatchObject({ cards: 2, blocked: 20 });
  expect(memory.triage().relatedChoices?.[0]?.taskIds).not.toContain(leads.get(0));
  setDescription.run(formText, conflict.id);
  const last = claimed[19]!;
  const update = jobs.sql("UPDATE application_details SET attempt=? WHERE application_id=?");
  update.run(last.attempt + 1, last.id);
  expect(memory.counts()).toMatchObject({ question: 4, cards: 2, blocked: 20 });
  update.run(last.attempt, last.id);
  show("/job-finder/actions");
  const card = within(await screen.findByRole("article", { name: formText }));
  fireEvent.click(card.getByRole("button", { name: "Review 20 roles" }));
  const modal = within(await screen.findByRole("dialog"));
  const roles = await modal.findAllByRole("checkbox");
  expect(roles).toHaveLength(20);
  fireEvent.click(roles[0]!);
  fireEvent.click(modal.getByRole("button", { name: "Yes" }));
  fireEvent.click(modal.getByRole("button", { name: "Save and continue (19)" }));
  await waitFor(() => expect(memory.waitingQuestions()).toHaveLength(1));
  expect(memory.counts()).toMatchObject({ question: 1, cards: 1, blocked: 1 });
  expect(memory.listAnswers({}).total).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(memory.waitingQuestions()).toHaveLength(20));
  expect(memory.counts()).toMatchObject({ question: 4, cards: 1, blocked: 20 });
  expect(await screen.findByRole("button", { name: "Review 20 roles" })).toBeTruthy();
});

it("offers review from either paraphrase of the same employer field without widening the answer", async () => {
  useWorkbench();
  const formText = "Can you work four days at our main office each week?";
  const [first, second, other] = claimed;
  jobs.sql("UPDATE jobs SET company='One Office' WHERE id IN (?,?)").run(first!.jobId, second!.jobId);
  const tasks = [first!, second!, other!].map((row, i) => {
    const key = `office-${i}`;
    const task = ask(i, key, ["Four days at the office?", "Work on site four days?", "Could you commute?"][i], "boolean");
    jobs.sql(`INSERT INTO application_details
      (application_id,attempt,resume_artifact_json,profile_digest,execution_json)
      VALUES (?,?,'{}','test',?)`).run(row.id, row.attempt, JSON.stringify({
        questions: [{ id: key, description: formText }],
      }));
    return task;
  });
  const memory = applications.needsYou;
  const match = [{ formText, taskIds: [tasks[0]!.id, tasks[1]!.id] }];
  expect(memory.triage().relatedChoices).toEqual(match);
  const changeAttempt = jobs.sql("UPDATE application_details SET attempt=? WHERE application_id=?");
  changeAttempt.run(second!.attempt + 1, second!.id);
  expect(memory.triage().relatedChoices).toBeUndefined();
  changeAttempt.run(second!.attempt, second!.id);
  show("/job-finder/actions");
  const links = await screen.findAllByRole("button", { name: "Review 2 questions together" });
  expect(links).toHaveLength(2);
  fireEvent.click(links[1]!);
  const modal = within(await screen.findByRole("dialog"));
  expect(await modal.findByText(formText)).toBeTruthy();
  expect(modal.queryByText("Could you commute?")).toBeNull();
  expect(memory.triage().total).toBe(3);
  fireEvent.click(modal.getByRole("button", { name: "Yes" }));
  fireEvent.click(modal.getByRole("button", { name: "Save and continue (2)" }));
  await waitFor(() => expect(memory.triage().total).toBe(1));
  expect(applications.getApplication(other!.id)?.state).toBe("needs_you");
  expect(memory.findAnswer("office-0")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(memory.triage().relatedChoices).toEqual(match));
});

it("answers differently worded cards together for just the checked roles with one Undo", async () => {
  const start = useWorkbench();
  ask(0, "office", "Can you be onsite four days?", "boolean");
  ask(1, "office", "Can you be onsite four days?", "boolean");
  ask(
    2,
    "schedule",
    "Can you work from the office Monday through Thursday?",
    "boolean",
  );
  show("/job-finder/actions");
  const region = within(
    await screen.findByRole("region", { name: "Answer once" }),
  );
  for (const pick of region.getAllByRole("checkbox", { name: /^Select /u }))
    fireEvent.click(pick);
  fireEvent.click(screen.getByRole("button", { name: "Answer together" }));
  const modal = within(await screen.findByRole("dialog"));
  fireEvent.click(await modal.findByRole("checkbox", { name: /Employer 1/u }));
  fireEvent.click(modal.getByRole("button", { name: "Yes" }));
  fireEvent.click(modal.getByRole("button", { name: "Save and continue (2)" }));
  const states = () =>
    claimed.map((a) => applications.getApplication(a.id)?.state);
  await waitFor(() =>
    expect(states()).toEqual(["queued", "needs_you", "queued"]),
  );
  expect(start).toHaveBeenCalledTimes(1);
  expect(applications.needsYou.findAnswer("office")).toBeNull();
  expect(applications.needsYou.findAnswer("schedule")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(states()).toEqual(["needs_you", "needs_you", "needs_you"]),
  );
  expect(applications.needsYou.waitingQuestions()).toHaveLength(3);
});

it("keeps both forms waiting if a shared option is missing and lets me correct it in place", async () => {
  const start = useWorkbench();
  request(0, {
    key: "onsite",
    prompt: "How many onsite days?",
    input: "choice",
    options: ["1", "2", "3"],
  });
  request(1, {
    key: "inOffice",
    prompt: "Days per week in the office?",
    input: "choice",
    options: ["4", "5", "3"],
  });
  show("/job-finder/actions");
  const region = within(
    await screen.findByRole("region", { name: "Answer once" }),
  );
  for (const pick of region.getAllByRole("checkbox", { name: /^Select /u }))
    fireEvent.click(pick);
  fireEvent.click(screen.getByRole("button", { name: "Answer together" }));
  const modal = within(await screen.findByRole("dialog"));
  const first = await modal.findByRole("button", { name: /^(1|4)$/u });
  fireEvent.click(first);
  const save = () =>
    fireEvent.click(
      modal.getByRole("button", { name: "Save and continue (2)" }),
    );
  save();
  const issue = await modal.findByRole("alert");
  expect(issue.textContent).toContain("Nothing saved this time");
  expect(issue.textContent).toContain(
    first.textContent === "1" ? "Employer 1" : "Employer 0",
  );
  expect(first.getAttribute("aria-pressed")).toBe("true");
  expect(applications.needsYou.waitingQuestions()).toHaveLength(2);
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(modal.getByRole("button", { name: "3" }));
  expect(modal.queryByRole("alert")).toBeNull();
  save();
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(applications.needsYou.waitingQuestions()).toHaveLength(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(applications.needsYou.waitingQuestions()).toHaveLength(2),
  );
});

it("offers per-role answers for one question shared by several jobs", async () => {
  const start = useWorkbench();
  const prompt = "Can you travel to this office?";
  ask(0, "office", prompt, "boolean");
  ask(1, "office", prompt, "boolean");
  const other = ask(2, "hours", "Can you work this shift?", "boolean");
  show("/job-finder/actions");
  const region = within(
    await screen.findByRole("region", { name: "Answer once" }),
  );
  const pick = (name: string) =>
    fireEvent.click(region.getByRole("checkbox", { name: `Select ${name}` }));
  pick(other.prompt);
  const action = () =>
    screen.queryByRole("button", { name: "Answer together" });
  expect(action()).toBeNull();
  pick(other.prompt);
  pick(prompt);
  expect(action()).toBeTruthy();
  fireEvent.click(action()!);
  const modal = within(await screen.findByRole("dialog"));
  fireEvent.click(await modal.findByRole("button", { name: "Yes" }));
  fireEvent.click(
    modal.getByRole("button", { name: /Edit separately.*Employer 1/u }),
  );
  const second = within(modal.getByRole("group", { name: /Employer 1/u }));
  fireEvent.click(second.getByRole("button", { name: "No" }));
  expect(modal.getAllByText(prompt)).toHaveLength(1);
  expect(modal.getByText("1 shared · 1 separate · 0 unchecked")).toBeTruthy();
  fireEvent.click(modal.getByRole("button", { name: "Save and continue (2)" }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  const memory = applications.needsYou;
  expect(claimed.map((a) => memory.answeredFields(a.id)[0]?.answer)).toEqual([
    "Yes",
    "No",
    undefined,
  ]);
  expect(memory.counts().saved).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(memory.waitingQuestions()).toHaveLength(3));
});

it("repairs just the conflicting answer when two employers have no choice in common", async () => {
  const start = useWorkbench();
  request(0, {
    key: "onsite",
    prompt: "How many onsite days?",
    input: "choice",
    options: ["1", "2"],
  });
  request(1, {
    key: "otherOffice",
    prompt: "Days per week in the office?",
    input: "choice",
    options: ["4", "5"],
  });
  show("/job-finder/actions");
  const region = within(
    await screen.findByRole("region", { name: "Answer once" }),
  );
  for (const pick of region.getAllByRole("checkbox", { name: /^Select /u }))
    fireEvent.click(pick);
  fireEvent.click(screen.getByRole("button", { name: "Answer together" }));
  const modal = within(await screen.findByRole("dialog"));
  const first = await modal.findByRole("button", { name: /^(1|4)$/u });
  fireEvent.click(first);
  const save = modal.getByRole("button", { name: "Save and continue (2)" });
  fireEvent.click(save);
  expect((await modal.findByRole("alert")).textContent).toContain(
    "Nothing saved",
  );
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(modal.getByRole("button", { name: "Edit this answer" }));
  const other = modal.getByRole("button", {
    name: first.textContent === "1" ? "4" : "1",
  });
  expect(document.activeElement).toBe(other);
  fireEvent.click(other);
  expect(first.getAttribute("aria-pressed")).toBe("true");
  expect(other.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(save);
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  const memory = applications.needsYou;
  expect(memory.answeredFields(claimed[0]!.id)[0]?.answer).toBe("1");
  expect(memory.answeredFields(claimed[1]!.id)[0]?.answer).toBe("4");
  expect(memory.counts().saved).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(memory.waitingQuestions()).toHaveLength(2));
});

it("keeps individual replies separate even for two roles sharing one card", async () => {
  const start = useWorkbench();
  ask(0, "days", "How many days?");
  ask(1, "days", "How many days?");
  ask(2, "otherDays", "Days per week?");
  show("/job-finder/actions");
  await screen.findByRole("region", { name: "Write or upload" });
  for (const pick of screen.getAllByRole("checkbox", { name: /^Select /u }))
    fireEvent.click(pick);
  fireEvent.click(screen.getByRole("button", { name: "Answer together" }));
  const modal = within(await screen.findByRole("dialog"));
  const shared = await modal.findByRole("textbox", { name: "Shared answer" });
  fireEvent.change(shared, { target: { value: "Two" } });
  const separate = () =>
    modal.getByRole("button", { name: /Edit separately.*Employer 1/u });
  fireEvent.click(separate());
  const edit = () => modal.getByRole("textbox", { name: /Employer 1/u });
  expect((edit() as HTMLTextAreaElement).value).toBe("Two");
  fireEvent.change(edit(), { target: { value: "Three" } });
  const checked = modal.getByRole("checkbox", { name: /Employer 1/u });
  fireEvent.click(checked);
  fireEvent.change(shared, { target: { value: "One" } });
  fireEvent.click(checked);
  expect((edit() as HTMLTextAreaElement).value).toBe("Three");
  fireEvent.click(
    modal.getByRole("button", { name: /Use shared answer.*Employer 1/u }),
  );
  expect(modal.queryByRole("textbox", { name: /Employer 1/u })).toBeNull();
  fireEvent.click(separate());
  fireEvent.change(edit(), { target: { value: "" } });
  const save = modal.getByRole("button", { name: "Save and continue (3)" });
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.change(edit(), { target: { value: "Four" } });
  fireEvent.click(save);
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  const memory = applications.needsYou;
  expect(claimed.map((a) => memory.answeredFields(a.id)[0]?.answer)).toEqual([
    "One",
    "Four",
    "One",
  ]);
  expect(memory.counts().saved).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(memory.waitingQuestions()).toHaveLength(3));
});

it("opens on the workbench with Answer once, Browser steps and Write or upload, and links Saved answers to Profile", async () => {
  useWorkbench();
  // The asking model labeled notice period as the person's on every site.
  request(0, { answerScope: "global" });
  request(1, { answerScope: "global" });
  request(2, {
    kind: "captcha",
    key: "captcha",
    prompt: "Solve the CAPTCHA",
    scope: { siteOrigin: "https://jobs.example.test" },
  });
  request(2, { key: "why", prompt: "Why this team?", answerScope: "employer" });
  show("/job-finder/actions");
  const answerOnce = await screen.findByRole("region", { name: "Answer once" });
  const card = within(answerOnce).getByRole("article", {
    name: "What is your notice period?",
  });
  expect(card.textContent).toMatch(
    /Continues 2 applications · Employer [01], Employer [01]/u,
  );
  expect(
    within(card)
      .getByRole("button", { name: "All sites" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  const onPage = screen.getByRole("region", { name: "Browser steps" });
  expect(within(onPage).getByText(/1 application waiting at Employer 2/u));
  expect(
    within(onPage).getByRole("button", { name: "Open page" }),
  ).toBeTruthy();
  expect(
    within(onPage).getByRole("button", { name: "Check again" }),
  ).toBeTruthy();
  const write = screen.getByRole("region", { name: "Write or upload" });
  expect(within(write).getByRole("textbox", { name: "Why this team?" }));
  expect(screen.getByRole("button", { name: "Saved answers" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^All items/u }));
  await screen.findByRole("list", { name: "Things needing you" });
});

it("counts cards the way the Workbench shows them and holds back a click on a card that just moved into place", async () => {
  useWorkbench();
  // One question two forms ask, two questions the model linked to one fact,
  // and a Yes/No question each employer asked about itself.
  for (const index of [0, 1])
    request(index, {
      key: "portuguese",
      prompt: "Do you speak Portuguese at B2 level?",
      input: "boolean",
    });
  request(2, {
    key: "office-2",
    prompt: "Can you work from our Lisbon office?",
    input: "boolean",
    factKey: "lisbon_office",
  });
  request(0, {
    key: "office-0",
    prompt: "Are you able to work on-site in Lisbon?",
    input: "boolean",
    factKey: "lisbon_office",
  });
  const prior = [0, 1].map((index) =>
    request(index, {
      key: `prior-${index}`,
      prompt: `Have you previously worked at Employer ${index}?`,
      input: "boolean",
      answerScope: "employer",
    }),
  );
  const badge = renderHook(() => useNeedsYouCount());
  show("/job-finder/actions");
  const answerOnce = await screen.findByRole("region", { name: "Answer once" });
  expect(within(answerOnce).getAllByRole("article")).toHaveLength(2);
  // Employer questions with choices are answered, not written or uploaded.
  const employer = screen.getByRole("region", {
    name: "Answer for one employer",
  });
  expect(within(employer).getAllByRole("article")).toHaveLength(2);
  // Plain labels: no internal application numbers, no role chooser promised.
  expect(employer.textContent).not.toMatch(/#\d/u);
  expect(employer.textContent).not.toMatch(/roles you choose/u);
  expect(employer.textContent).toContain("reuse facts about this employer");
  expect(employer.textContent).toContain("Choices about a specific role stay with that role.");
  expect(employer.textContent).not.toMatch(/Only for Employer/u);
  expect(
    screen.getByRole("button", { name: /^For one employer \d+$/u }),
  ).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Write or upload" })).toBeNull();
  // Five raw items, four cards holding up three applications: the badge,
  // the Workbench tab and its header all say four.
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Workbench 4" })).toBeTruthy(),
  );
  expect(
    screen.getAllByText("4 waiting for you · holding up 3 applications")
      .length,
  ).toBeGreaterThan(0);
  await waitFor(() => expect(badge.result.current).toBe(4));
  expect(applications.needsYou.counts()).toMatchObject({
    question: 5,
    cards: 4,
    blocked: 3,
  });

  const card = (index: number) =>
    screen.getByRole("article", {
      name: `Have you previously worked at Employer ${index}?`,
    });
  // The second click at the first employer's Yes must not spill into another card.
  fireEvent.click(within(card(0)).getByRole("button", { name: "Yes" }), { detail: 1 });
  await waitFor(() =>
    expect(
      screen.queryByRole("article", {
        name: "Have you previously worked at Employer 0?",
      }),
    ).toBeNull(),
  );
  // Focus lands on the card that moved up, never on one of its answers.
  await waitFor(() => expect(document.activeElement).toBe(card(1)));
  await waitFor(() => expect(badge.result.current).toBe(3));
  // A pointer click arriving as the next card moves into place does nothing.
  fireEvent.click(within(card(1)).getByRole("button", { name: "Yes" }), {
    detail: 1,
  });
  expect(
    applications.needsYou
      .triage()
      .writeUpload.map((item) => item.task.id),
  ).toEqual([prior[1]!.id]);
  // Once it has settled, the same click answers it.
  await new Promise((resolve) => setTimeout(resolve, CARD_SETTLE_MS + 20));
  fireEvent.click(within(card(1)).getByRole("button", { name: "Yes" }), {
    detail: 1,
  });
  await waitFor(() =>
    expect(applications.needsYou.triage().writeUpload).toEqual([]),
  );
  await waitFor(() => expect(badge.result.current).toBe(2));
  badge.unmount();
});

it("never lets the second press of a double press answer the employer left on a shared card", async () => {
  useWorkbench();
  const shared = [0, 1].map((index) =>
    request(index, {
      key: "prior",
      prompt: "Have you previously worked at this company?",
      input: "boolean",
      options: ["Yes", "No"],
      answerScope: "employer",
    }),
  );
  expect(shared[1]!.id).toBe(shared[0]!.id);
  show("/job-finder/actions");
  const card = () =>
    screen.getByRole("article", {
      name: "Have you previously worked at this company?",
    });
  await screen.findByRole("article", {
    name: "Have you previously worked at this company?",
  });
  const picker = await within(card()).findByRole("combobox", {
    name: "Company or role",
  });
  const first = [...(picker as HTMLSelectElement).options].find((option) =>
    option.label.startsWith("Employer 0"),
  )!;
  fireEvent.change(picker, { target: { value: first.value } });
  fireEvent.click(within(card()).getByRole("button", { name: "Yes" }), {
    detail: 1,
  });
  // Employer 0 is answered; the same card now answers Employer 1 by itself.
  await waitFor(() =>
    expect(
      within(card()).queryByRole("combobox", { name: "Company or role" }),
    ).toBeNull(),
  );
  const open = () =>
    applications.needsYou
      .triage()
      .writeUpload.map((item) => item.task.id)
      .concat(applications.needsYou.triage().answerOnce.flatMap((g) => g.taskIds));
  const waiting = open();
  expect(waiting).toHaveLength(1);
  // The double press's second click, where the first one landed.
  fireEvent.click(within(card()).getByRole("button", { name: "Yes" }), {
    detail: 2,
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(open()).toEqual(waiting);
  expect(
    applications.getApplication(claimed[1]!.id)?.state,
  ).toBe("needs_you");
  // A deliberate press once it has settled answers it.
  await new Promise((resolve) => setTimeout(resolve, CARD_SETTLE_MS + 20));
  fireEvent.click(within(card()).getByRole("button", { name: "Yes" }), {
    detail: 1,
  });
  await waitFor(() => expect(open()).toEqual([]));
});

it("remembers a matching answer from the role without sharing its essay or requiring a trip to Workbench", async () => {
  const start = useWorkbench();
  const notice = request(0, { answerScope: "global" });
  const essay = request(0, {
    key: "why", prompt: "Why do you want this role?", answerScope: "employer",
  });
  const app = claimed[0]!;
  show(`/job-finder/actions?view=application&applicationId=${app.id}`);
  const checkbox = await screen.findByRole("checkbox", {name: /Remember for matching questions/});
  expect(checkbox.getAttribute("aria-checked")).toBe("false");
  const text = screen.getByRole("textbox", {name: notice.prompt});
  fireEvent.change(text, { target: { value: "Three weeks" } });
  fireEvent.click(checkbox);
  expect(checkbox.getAttribute("aria-checked")).toBe("true");
  fireEvent.change(text, { target: { value: "" } });
  expect(checkbox.getAttribute("aria-checked")).toBe("false");
  fireEvent.change(text, { target: { value: "One month" } });
  fireEvent.click(checkbox);
  fireEvent.change(screen.getByRole("textbox", {name: essay.prompt}), {target: {value: "Personal response"}});
  fireEvent.click(screen.getByRole("button", {name: "Save 2 answers and continue"}));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  const memory = applications.needsYou;
  expect(memory.counts().saved).toBe(1);
  expect(memory.answeredFields(app.id)).toHaveLength(2);
  fireEvent.click(await screen.findByRole("button", {name: "Undo"}));
  await waitFor(() => expect(memory.counts().saved).toBe(0));
  expect(memory.waitingQuestions()).toHaveLength(2);
});

it("answers a shared field for selected applications without copying private answers or opting in another role", async () => {
  const start = useWorkbench();
  const common = ask(0);
  expect(ask(1).id).toBe(common.id);
  expect(ask(2).id).toBe(common.id);
  const privateOne = request(0, {
    key: "why",
    prompt: "Why this position?",
    answerScope: "employer",
  });
  const [one, two, three] = claimed;
  show(`/job-finder/actions?view=application&applicationId=${one!.id}`);
  const name = common.prompt;
  const box = await screen.findByRole("textbox", { name });
  fireEvent.change(box, { target: { value: "Two weeks" } });
  fireEvent.change(screen.getByRole("textbox", { name: privateOne.prompt }), {
    target: { value: "Private response" },
  });
  fireEvent.click(screen.getByText("Also answer for other roles (2)"));
  const pick = () =>
    screen.getByRole("checkbox", { name: /Employer 1.*Engineer 1/u });
  expect(pick().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(pick());
  expect(
    screen.getByRole("button", {
      name: "Save 2 answers for 2 roles and continue",
    }),
  ).toBeTruthy();
  fireEvent.change(box, { target: { value: "" } });
  fireEvent.change(box, { target: { value: "Four weeks" } });
  fireEvent.click(screen.getByText("Also answer for other roles (2)"));
  expect(pick().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(pick());
  fireEvent.click(
    screen.getByRole("button", {
      name: "Save 2 answers for 2 roles and continue",
    }),
  );
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  const memory = applications.needsYou;
  expect(
    memory
      .answeredFields(one!.id)
      .map((r) => r.answer)
      .sort(),
  ).toEqual(["Four weeks", "Private response"]);
  expect(memory.answeredFields(two!.id).map((r) => r.answer)).toEqual([
    "Four weeks",
  ]);
  expect(memory.answeredFields(three!.id)).toEqual([]);
  expect(memory.counts().saved).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(applications.getApplication(two!.id)?.state).toBe("needs_you"),
  );
  expect(memory.details(common.id)?.draft?.workbench?.applicationIds).toEqual([
    one!.id,
  ]);
});

it("answers a shared question and a written one together for just the chosen application, with one Undo", async () => {
  const start = useWorkbench();
  const common = ask(0);
  ask(1);
  const essay = request(0, {
    key: "why",
    prompt: "Why this role?",
    answerScope: "employer",
  });
  const one = claimed[0]!;
  const two = claimed[1]!;
  const first = show("/job-finder/actions");
  fireEvent.click(
    await screen.findByRole("button", { name: "By application" }),
  );
  const list = await screen.findByRole("list", {
    name: "Waiting applications",
  });
  expect(within(list).getAllByRole("button")[0]?.textContent).toContain(
    "Employer 1",
  );
  // Each row says when one of its answers can continue another role too.
  expect(
    within(list).getByRole("button", { name: /Employer 1/u }).textContent,
  ).toContain("1 question · shared with 1 other role");
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find an application" }),
    { target: { value: "Engineer 0" } },
  );
  expect(within(list).getAllByRole("button")).toHaveLength(1);
  expect(within(list).getByRole("button").textContent).toContain(
    "2 questions · shared with 1 other role",
  );
  fireEvent.click(within(list).getByRole("button", { name: /Employer 0/u }));
  // Before any answer, the shared question names who else waits on it.
  expect(
    (await screen.findByText(/^Also waiting on this:/u)).textContent,
  ).toMatch(
    /^Also waiting on this: Employer 1 · \S.*\. After you answer, you can choose them too\.$/u,
  );
  fireEvent.change(
    await screen.findByRole("textbox", { name: common.prompt }),
    { target: { value: "Three weeks" } },
  );
  first.unmount();
  await waitFor(() =>
    expect(applications.needsYou.details(common.id)?.draft?.answer).toBe(
      "Three weeks",
    ),
  );
  expect(start).not.toHaveBeenCalled();
  show(`/job-finder/actions?view=application&applicationId=${one.id}`);
  expect(
    await screen.findByRole("textbox", { name: common.prompt }),
  ).toHaveProperty("value", "Three weeks");
  fireEvent.change(screen.getByRole("textbox", { name: essay.prompt }), {
    target: { value: "Team fit" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Save 2 answers and continue" }),
  );
  await waitFor(() => expect(start).toHaveBeenCalledWith(true));
  expect(start).toHaveBeenCalledTimes(1);
  expect(applications.getApplication(one.id)?.state).toBe("queued");
  expect(applications.getApplication(two.id)?.state).toBe("needs_you");
  expect(
    applications.needsYou
      .answeredFields(one.id)
      .map((row) => row.answer)
      .sort(),
  ).toEqual(["Team fit", "Three weeks"]);
  expect(applications.needsYou.answeredFields(two.id)).toEqual([]);
  expect(applications.needsYou.counts().saved).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(applications.getApplication(one.id)?.state).toBe("needs_you"),
  );
  expect(applications.needsYou.details(essay.id)?.draft?.answer).toBe(
    "Team fit",
  );
  expect(
    applications.needsYou.details(common.id)?.draft?.workbench?.applicationIds,
  ).toEqual([one.id]);
});

it("keeps another role's draft private and lists file and page steps separately from written answers", async () => {
  useWorkbench();
  const common = ask(0);
  ask(1);
  const upload = ask(1, "sample", "Upload a portfolio", "file");
  const browser = request(1, {
    key: "auth",
    kind: "sign_in",
    prompt: "Sign in to continue",
    scope: { siteOrigin: "https://jobs.example.test" },
  });
  const parked = ask(1, "rate", "Hourly rate?");
  applications.needsYou.park({ taskIds: [parked.id], parked: true });
  applications.needsYou.saveDraft({
    id: common.id,
    answer: "Private to Employer 0",
    revision: 0,
    remember: false,
    workbench: {
      taskIds: [common.id],
      applicationIds: [claimed[0]!.id],
      profileTarget: null,
    },
  });
  show(`/job-finder/actions?view=application&applicationId=${claimed[1]!.id}`);
  expect(await screen.findByText(/draft for another selection/iu)).toBeTruthy();
  expect(screen.queryByDisplayValue("Private to Employer 0")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  for (const item of [upload, browser, parked]) {
    expect(
      screen
        .getByRole("link", { name: new RegExp(item.prompt, "u") })
        .getAttribute("href"),
    ).toContain(encodeURIComponent(JSON.stringify({ focusId: item.id })));
  }
  expect(
    screen.queryByRole("button", { name: /Save \d+ answers?/u }),
  ).toBeNull();
});

it("recovers an unfinished Workbench answer and its selected scope without confirming it or waking Apply", async () => {
  const start = useWorkbench();
  const task = request(0, { factKey: "notice" });
  const essay = request(1, {
    key: "why",
    prompt: "Why this team?",
    answerScope: "employer",
  });
  const first = show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: task.prompt });
  fireEvent.click(
    within(card).getByRole("button", { name: "Company or role only" }),
  );
  fireEvent.change(within(card).getByRole("textbox"), {
    target: { value: "Six weeks" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: essay.prompt }), {
    target: { value: "I like the team" },
  });
  first.unmount();
  await waitFor(() =>
    expect(applications.needsYou.details(task.id)?.draft?.answer).toBe(
      "Six weeks",
    ),
  );
  expect(applications.needsYou.details(essay.id)?.draft?.answer).toBe(
    "I like the team",
  );
  expect(applications.needsYou.findAnswer(task.key)).toBeNull();
  expect(start).not.toHaveBeenCalled();
  show("/job-finder/actions");
  const restored = await screen.findByRole("article", { name: task.prompt });
  expect(within(restored).getByRole("textbox")).toHaveProperty(
    "value",
    "Six weeks",
  );
  expect(
    within(restored).getByRole("button", {
      name: "Company or role only",
      pressed: true,
    }),
  ).toBeTruthy();
  expect(screen.getByRole("textbox", { name: essay.prompt })).toHaveProperty(
    "value",
    "I like the team",
  );
  fireEvent.click(
    within(restored).getByRole("button", { name: "Save answer" }),
  );
  await waitFor(() => expect(start).toHaveBeenCalledWith(true));
  expect(applications.needsYou.findAnswer(task.key)).toBeNull();
  expect(applications.needsYou.details(essay.id)?.draft?.answer).toBe(
    "I like the team",
  );
});

it("parks a shared question directly from All items, keeps a fresh edit and undoes without continuing either form", async () => {
  const start = useWorkbench();
  const first = request(0, { factKey: "notice" });
  expect(request(1, { factKey: "notice" }).id).toBe(first.id);
  show();
  const field = await screen.findByRole("textbox", { name: first.prompt });
  fireEvent.change(field, { target: { value: "After graduation" } });
  fireEvent.click(screen.getByRole("button", { name: "Park for later" }));
  await screen.findByRole("button", { name: "Unpark" });
  expect(applications.needsYou.details(first.id)?.task.parkedAt).toBeTruthy();
  expect(applications.needsYou.details(first.id)?.draft?.answer).toBe(
    "After graduation",
  );
  expect(screen.getByText(/2 applications are waiting/)).toBeTruthy();
  const pane = screen.getByRole("region", { name: "Task details" });
  expect(pane.textContent).not.toContain("ACTION NEEDED");
  expect(pane.textContent).not.toContain("shown on each");
  fireEvent.click(
    within(pane).getByText("Progress and send status for 2 applications"),
  );
  const destinations = within(pane)
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"));
  for (const row of claimed.slice(0, 2)) {
    expect(destinations).toContain(
      `/job-finder/applications?jobId=${row.jobId}`,
    );
  }
  const list = screen.getByRole("list", { name: "Things needing you" });
  await waitFor(() => expect(list.textContent).toContain("Parked"));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByRole("button", { name: "Park for later" });
  expect(pane.textContent).toContain("ACTION NEEDED");
  expect(
    applications.needsYou.details(first.id)?.task.parkedAt,
  ).toBeUndefined();
  expect(screen.getByRole("textbox", { name: first.prompt })).toHaveProperty(
    "value",
    "After graduation",
  );
  expect(applications.needsYou.findAnswer(first.key)).toBeNull();
  expect(start).not.toHaveBeenCalled();
});

it("keeps a company-only Workbench draft on its exact role when completed from All items", async () => {
  const start = useWorkbench();
  const first = request(0, { factKey: "notice" });
  const second = request(1, { factKey: "notice" });
  expect(second.id).toBe(first.id);
  const chosen = claimed[1]!.id;
  applications.needsYou.saveDraft({
    id: first.id,
    revision: 0,
    answer: "Three weeks",
    remember: false,
    workbench: { applicationIds: [chosen], profileTarget: null },
  });
  show();
  const field = await screen.findByRole("textbox", { name: first.prompt });
  expect(field).toHaveProperty("value", "Three weeks");
  fireEvent.change(field, { target: { value: "Four weeks" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() =>
    expect(
      applications.needsYou.details(first.id)?.applications.map((a) => a.id),
    ).toEqual([claimed[0]!.id]),
  );
  expect(applications.needsYou.details(first.id)?.draft).toBeNull();
  expect(applications.needsYou.findAnswer(first.key)).toBeNull();
  expect(start).toHaveBeenCalledWith(true);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(applications.needsYou.details(first.id)?.applications).toHaveLength(
      2,
    ),
  );
  expect(applications.needsYou.details(first.id)?.draft).toMatchObject({
    answer: "Four weeks",
    remember: false,
    workbench: { applicationIds: [chosen], profileTarget: null },
  });
  expect(applications.needsYou.answerProgress()).toEqual([]);
  expect(applications.getApplication(chosen)?.state).toBe("needs_you");
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: first.prompt })).toHaveProperty(
      "value",
      "Four weeks",
    ),
  );
});

const countryPermission = {
  key: "permit-de",
  prompt: "Are you allowed to work here?",
  input: "boolean" as const,
  scope: { siteOrigin: "https://jobs.example.test", country: "DE" },
  askReason: {
    kind: "no_source" as const,
    detail: "Permission for this role",
    eligibilityContext: {
      kind: "work_authorization" as const,
      country: "DE",
      fingerprint: "a".repeat(64),
      jobId: null,
    },
  },
};

it("offers country-wide reuse explicitly on a single work permission", async () => {
  request(0, countryPermission);
  show();
  fireEvent.click(await screen.findByText("Remember for matching questions"));
  const scope = await screen.findByRole("combobox", {
    name: "Where to reuse this answer",
  });
  expect(scope).toHaveProperty("value", "site");
  fireEvent.change(scope, { target: { value: "global" } });
  fireEvent.click(screen.getByRole("button", { name: "Yes" }));
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() =>
    expect(
      applications.needsYou.findAnswer(countryPermission.key, {
        country: "DE",
      }),
    ).toBe("Yes"),
  );
  expect(applications.needsYou.findAnswer(countryPermission.key)).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(applications.needsYou.counts().saved).toBe(0);
  expect(applications.needsYou.waitingQuestions()).toHaveLength(1);
});

it("shows the country before a one-click workbench answer and saves it across sites only when chosen", async () => {
  useWorkbench();
  request(0, { ...countryPermission, answerScope: "global" });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", {
    name: countryPermission.prompt,
  });
  const broad = within(card).getByRole("button", { name: "Every site · DE" });
  expect(broad.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(broad);
  expect(
    within(card).queryByRole("combobox", { name: "Also add to Profile" }),
  ).toBeNull();
  fireEvent.click(within(card).getByRole("button", { name: "No" }));
  await waitFor(() =>
    expect(
      applications.needsYou.findAnswer(countryPermission.key, {
        country: "DE",
      }),
    ).toBe("No"),
  );
  expect(
    applications.needsYou.findAnswer(countryPermission.key, { country: "GB" }),
  ).toBeNull();
});

it("requires a role or employer before a scoped answer and keeps the other company on the card", async () => {
  const start = useWorkbench();
  jobs
    .sql("UPDATE jobs SET company='Acme' WHERE id IN (?,?)")
    .run(claimed[0]!.jobId, claimed[1]!.jobId);
  const task = request(0, { factKey: "notice" });
  request(1, { factKey: "notice" });
  request(2, { factKey: "notice" });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: task.prompt });
  fireEvent.click(
    within(card).getByRole("button", { name: "Company or role only" }),
  );
  expect(within(card).getByRole("textbox").hasAttribute("disabled")).toBe(true);
  const picker = within(card).getByRole("combobox", {
    name: "Company or role",
  });
  const company = within(picker).getByRole<HTMLOptionElement>("option", {
    name: "Acme · All 2 waiting roles",
  });
  expect(within(picker).getAllByRole("option")).toHaveLength(5);
  for (const option of within(picker).getAllByRole("option"))
    expect(option.textContent).not.toMatch(/#\d/u);
  fireEvent.change(picker, { target: { value: company.value } });
  fireEvent.change(within(card).getByRole("textbox"), {
    target: { value: "Two weeks" },
  });
  fireEvent.click(within(card).getByRole("button", { name: "Save answer" }));
  await screen.findByText(/2 applications queued/u);
  expect(start).toHaveBeenCalledOnce();
  expect(
    applications.needsYou.details(task.id)?.applications.map((row) => row.id),
  ).toEqual([claimed[2]!.id]);
  expect(applications.needsYou.findAnswer("notice")).toBeFalsy();
  expect(await screen.findByText(/Only for Employer 2/u)).toBeTruthy();
  expect(within(card).getByRole<HTMLInputElement>("textbox").value).toBe("");
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(applications.needsYou.details(task.id)?.applications).toHaveLength(3);
});

it("saves an inline answer on Enter for every application, then focuses the next card", async () => {
  const startApplying = useWorkbench();
  request(0, { key: "notice-a", factKey: "notice_period" });
  request(1, {
    key: "notice-b",
    prompt: "How soon could you start?",
    factKey: "notice_period",
  });
  request(2, {
    key: "city",
    prompt: "Which city do you live in?",
    factKey: "current_city",
  });
  show("/job-finder/actions");
  const region = await screen.findByRole("region", { name: "Answer once" });
  const cards = within(region).getAllByRole("article");
  expect(cards).toHaveLength(2);
  const notice = cards.find((card) =>
    card.getAttribute("aria-label")?.includes("notice"),
  )!;
  const other = cards.find((card) => card !== notice)!;
  const input = within(notice).getByRole("textbox");
  fireEvent.change(input, { target: { value: "One month" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText(/2 applications queued/u);
  expect(applications.needsYou.findAnswer("notice-a")).toBe("One month");
  expect(applications.needsYou.findAnswer("notice-b")).toBeNull();
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued");
  expect(applications.getApplication(claimed[1]!.id)?.state).toBe("queued");
  expect(startApplying).toHaveBeenCalled();
  await waitFor(() =>
    expect(document.activeElement).toBe(within(other).getByRole("textbox")),
  );
});

it("saves a Yes/No answer in one click and undoes it from the toast", async () => {
  useWorkbench();
  const task = request(0, {
    key: "travel",
    prompt: "Can you travel?",
    input: "boolean",
    answerScope: "global",
  });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: "Can you travel?" });
  fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
  await waitFor(() =>
    expect(applications.needsYou.findAnswer("travel")).toBe("Yes"),
  );
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued");
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(applications.needsYou.findAnswer("travel")).toBeFalsy();
  expect(applications.needsYou.details(task.id)?.task.id).toBe(task.id);
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  await screen.findByRole("article", { name: "Can you travel?" });
});

it("skips and parks selected items in bulk, each with Undo", async () => {
  useWorkbench();
  ask(0);
  ask(1);
  const essay = request(2, {
    key: "why",
    prompt: "Why this team?",
    answerScope: "employer",
  });
  show("/job-finder/actions");
  await screen.findByRole("region", { name: "Answer once" });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Select What is your notice period?",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Skip selected" }));
  await screen.findByText("Skipped 2 applications.");
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("skipped");
  expect(applications.getApplication(claimed[1]!.id)?.state).toBe("skipped");
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  await screen.findByRole("region", { name: "Answer once" });

  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select Why this team?" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Park" }));
  await screen.findByText(/Parked 1 item/u);
  expect(applications.needsYou.details(essay.id)?.task.parkedAt).toBeTruthy();
  fireEvent.click(await screen.findByText("Parked 1"));
  fireEvent.click(screen.getByRole("button", { name: "Unpark" }));
  await waitFor(() =>
    expect(
      applications.needsYou.details(essay.id)?.task.parkedAt,
    ).toBeUndefined(),
  );
});

it("opens the exact waiting resume from an answer that still needs approval", async () => {
  useWorkbench();
  const row = claimed[0]!;
  const prompt = "Can you travel twice a year?";
  request(0, { key: "travel", prompt, input: "boolean", answerScope: "global" });
  jobs
    .sql("UPDATE resumes SET level='aggressive', approved_at=NULL WHERE job_id=?")
    .run(row.jobId);
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: (input: { state: "ready" | "uncertain" }) =>
        Promise.resolve(applications.listApplications(input)),
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
    },
  });
  function Review() {
    const { search } = useLocation();
    return <div>Review job {new URLSearchParams(search).get("jobId")}</div>;
  }
  render(
    <MemoryRouter initialEntries={["/job-finder/actions"]}>
      <ToastProvider>
        <main>
          <Routes>
            <Route path="/job-finder/actions" element={<NeedsYouScreen />} />
            <Route path="/job-finder/review-queue" element={<Review />} />
          </Routes>
        </main>
      </ToastProvider>
    </MemoryRouter>,
  );
  const card = await screen.findByRole("article", { name: prompt });
  fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
  const progress = await screen.findByRole("region", {
    name: "Applications continued from Needs you",
  });
  await within(progress).findByText("Answer saved. Approve the resume to continue.");
  expect(within(progress).queryByText("Queued for Apply")).toBeNull();
  expect(applications.claimNext()).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "All items 0" }));
  await screen.findByText("No more questions or site steps");
  expect(screen.queryByText("You're all caught up")).toBeNull();
  expect(screen.queryByText("Nothing needs you")).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: "Review in Shortlisted" }),
  );
  await screen.findByText(`Review job ${row.jobId}`);
  expect(applications.getApplication(row.id)).toMatchObject({
    state: "queued",
    resumeApprovalRequired: true,
  });
});

it("restores progress after leaving Needs you and keeps dismissal separate from Apply", async () => {
  const start = useWorkbench();
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: (input: { state: "ready" | "uncertain" }) =>
        Promise.resolve(applications.listApplications(input)),
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
    },
  });
  request(0, { factKey: "notice" });
  const initial = show("/job-finder/actions");
  const card = await screen.findByRole("article", {
    name: "What is your notice period?",
  });
  fireEvent.change(within(card).getByRole("textbox"), {
    target: { value: "Two weeks" },
  });
  fireEvent.click(within(card).getByRole("button", { name: "Save answer" }));
  await screen.findByText("Queued for Apply");
  initial.unmount();
  const next = applications.claimNext()!;
  const opened = show("/job-finder/actions");
  const progress = await screen.findByRole("region", {
    name: "Applications continued from Needs you",
  });
  expect(
    await within(progress).findByText("Filling in application…"),
  ).toBeTruthy();
  expect(
    within(progress).getByText("Resumed automatically after an answer"),
  ).toBeTruthy();
  expect(within(progress).getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(within(progress).getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Applications continued from Needs you" }),
    ).toBeNull(),
  );
  opened.unmount();
  show("/job-finder/actions");
  await screen.findByText("Nothing needs you.");
  expect(
    screen.queryByRole("region", { name: "Applications continued from Needs you" }),
  ).toBeNull();
  expect(applications.getApplication(next.id)).toEqual(next);
  expect(start).toHaveBeenCalledOnce();
});

it("moves each answered role into its own Workbench queue without a second action card", async () => {
  useWorkbench();
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: (input: { state: "ready" | "uncertain" }) =>
        Promise.resolve(applications.listApplications(input)),
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
    },
  });
  for (const index of [0, 1, 2]) request(index, { factKey: "notice" });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", {
    name: "What is your notice period?",
  });
  fireEvent.change(within(card).getByRole("textbox"), {
    target: { value: "Two weeks" },
  });
  fireEvent.click(within(card).getByRole("button", { name: "Save answer" }));
  await waitFor(() =>
    expect(screen.getAllByText("Queued for Apply")).toHaveLength(3),
  );
  act(() => {
    jobs
      .sql("UPDATE applications SET state='ready' WHERE id=?")
      .run(claimed[0]!.id);
    jobs
      .sql("UPDATE applications SET state='uncertain' WHERE id=?")
      .run(claimed[1]!.id);
    jobs.notify({
      cause: "application",
      stages: ["applied"],
      ids: null,
      searchId: null,
    });
  });
  const ready = await screen.findByRole("region", {
    name: "Ready for you to send",
  });
  const uncertain = await screen.findByRole("region", {
    name: "Check uncertain sends",
  });
  const progress = screen.getByRole("region", { name: "Applications continued from Needs you" });
  await waitFor(() =>
    expect(within(progress).getAllByRole("listitem")).toHaveLength(1),
  );
  expect(within(progress).getByText("Queued for Apply")).toBeTruthy();
  expect(
    within(ready).getByRole("button", { name: "Review application" }),
  ).toBeTruthy();
  expect(within(ready).getByRole("button", { name: "Open form" })).toBeTruthy();
  expect(
    within(uncertain).getByRole("button", { name: "Check with AI" }),
  ).toBeTruthy();
  expect(document.querySelectorAll("[data-answer-application]")).toHaveLength(
    3,
  );
});

it("refreshes both Workbench queues and triage once for a burst of application changes", async () => {
  useWorkbench();
  const triage = vi.spyOn(window.nestor.needsYou, "triage");
  const listApplications = vi.fn((input: { state: "ready" | "uncertain" }) =>
    Promise.resolve(applications.listApplications(input)),
  );
  const getApplicationDetails = vi.fn();
  Object.assign(window.nestor, {
    jobFinder: { listApplications, getApplicationDetails },
  });
  show("/job-finder/actions");
  await screen.findByText("Nothing needs you.");
  expect(listApplications).toHaveBeenCalledTimes(2);
  expect(triage).toHaveBeenCalledOnce();
  act(() => {
    for (const row of claimed) {
      jobs.sql("UPDATE applications SET state='ready' WHERE id=?").run(row.id);
    }
    for (let i = 0; i < 24; i++)
      jobs.notify({
        cause: "application",
        stages: ["applied"],
        ids: null,
        searchId: null,
      });
  });
  await screen.findByText("Ready to send · 3");
  await screen.findByRole("button", { name: "All items 3" });
  expect(triage).toHaveBeenCalledTimes(2);
  expect(listApplications).toHaveBeenCalledTimes(4);
  expect(getApplicationDetails).not.toHaveBeenCalled();
});

it("shows ready forms and every page of uncertain sends on the default Workbench, with no false all-clear", async () => {
  useWorkbench();
  const getApplicationDetails = vi.fn();
  const openApplication = vi
    .fn()
    .mockResolvedValue({ opened: true, retained: true });
  const checkUncertainSend = vi.fn().mockResolvedValue({
    checked: true,
    outcome: "outcome_uncertain",
    summary: "Awaiting confirmation",
  });
  const row = (id: number, state: string) => ({
    id,
    jobId: id + 100,
    state,
    company: "Example",
    title: `Role ${id}`,
    updatedAt: "2026-12-01T09:05:00.000Z",
  });
  Object.assign(window.nestor, {
    jobFinder: {
      openApplication,
      checkUncertainSend,
      getApplicationDetails,
      listApplications: ({
        state,
        cursor,
      }: {
        state: string;
        cursor?: string;
      }) =>
        Promise.resolve(
          state === "ready"
            ? {
                rows: cursor
                  ? [row(91, state)]
                  : [{ ...row(90, state), unfilledReady: true }],
                nextCursor: cursor ? null : "next-ready",
              }
            : {
                rows: [row(cursor ? 93 : 92, state)],
                nextCursor: cursor ? null : "second",
              },
        ),
    },
  });
  show("/job-finder/actions");
  const ready = await screen.findByRole("region", {
    name: "Ready for you to send",
  });
  const uncertain = screen.getByRole("region", {
    name: "Check uncertain sends",
  });
  expect(screen.queryByText("Nothing needs you.")).toBeNull();
  expect(within(ready).getByText("Example · Role 91")).toBeTruthy();
  expect(within(ready).queryByText("Example · Role 90")).toBeNull();
  expect(getApplicationDetails).not.toHaveBeenCalled();
  fireEvent.click(within(ready).getByRole("button", { name: "Open form" }));
  await waitFor(() =>
    expect(openApplication).toHaveBeenCalledExactlyOnceWith({ id: 91 }),
  );
  fireEvent.click(
    within(uncertain).getByRole("button", { name: "Check all with AI" }),
  );
  await waitFor(() =>
    expect(checkUncertainSend.mock.calls).toEqual([[{ id: 92 }], [{ id: 93 }]]),
  );
});

it("explains why an answer is useful when the role still has more steps", async () => {
  useWorkbench();
  request(0, { key: "notice", factKey: "notice" });
  request(0, { key: "city", factKey: "city", prompt: "Current city" });
  show("/job-finder/actions");
  const region = await screen.findByRole("region", { name: "Answer once" });
  // Each card says how close its role is, and offers to finish the role.
  expect(
    within(region).getAllByText(
      /1 application waits · 1 more answer after this/,
    ),
  ).toHaveLength(2);
  expect(
    within(region)
      .getAllByRole("link", { name: /^Finish every step for / })
      .map((link) => link.getAttribute("href")),
  ).toEqual([
    `/job-finder/actions?view=application&applicationId=${claimed[0]!.id}`,
    `/job-finder/actions?view=application&applicationId=${claimed[0]!.id}`,
  ]);
  expect(region.textContent).not.toContain("Unlocks 0");
});

it("keeps current blockers on live cards and the completed action in the notification", async () => {
  useWorkbench();
  const notice = request(0, { key: "notice", factKey: "notice" });
  request(1, { key: "notice-1", factKey: "notice" });
  request(1, { key: "city", factKey: "city", prompt: "Current city" });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: notice.prompt });
  const still = within(card).getByText(/also needs “Current city”/u);
  expect(still.closest("[data-still-needs]")).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "All sites" }));
  fireEvent.change(within(card).getByRole("textbox"), {
    target: { value: "Two weeks" },
  });
  fireEvent.click(within(card).getByRole("button", { name: "Save answer" }));
  await screen.findByText(/1 application queued\./u);
  expect(screen.queryByText(/still needs another answer or step/u)).toBeNull();
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued");
  expect(applications.getApplication(claimed[1]!.id)?.state).toBe("needs_you");
});

it("starts an employer question shared by one employer's roles on those roles", async () => {
  useWorkbench();
  jobs
    .sql("UPDATE jobs SET company='Acme' WHERE id IN (?,?)")
    .run(claimed[0]!.jobId, claimed[1]!.jobId);
  const task = request(0, {
    key: "events",
    prompt: "Can you attend our offsite twice a year?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "employer",
  });
  request(1, {
    key: "events",
    prompt: "Can you attend our offsite twice a year?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "employer",
    existingQuestionId: task.id,
  });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: task.prompt });
  const picker = within(card).getByRole<HTMLSelectElement>("combobox", {
    name: "Company or role",
  });
  expect(picker.selectedOptions[0]?.textContent).toBe(
    "Acme · All 2 waiting roles",
  );
  fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
  await waitFor(() =>
    expect(applications.getApplication(claimed[1]!.id)?.state).toBe("queued"),
  );
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued");
});

it("opens an own-browser posting with the prepared answer sheet and résumé right on its card", async () => {
  useWorkbench();
  const task = request(0, {
    kind: "other",
    key: "site_access",
    fieldKey: "site_access",
    scope: { siteOrigin: "https://jobs.example.test" },
    blockedUrl: "https://jobs.example.test/0",
    prompt: "Finish in your browser",
  });
  applications.block(claimed[0]!.id, claimed[0]!.attempt, "Browser refused");
  const run = vi.spyOn(window.nestor.needsYou, "run");
  const getApplicationDetails = vi.fn().mockResolvedValue({
    application: applications.getApplication(claimed[0]!.id),
    resumeFileName: "sample.pdf",
    resumeFilePath: "/synthetic/sample.pdf",
    reviewCard: {
      pageUrl: task.blockedUrl,
      answers: [{ question: "Notice", answer: "Two weeks", source: "Profile" }],
      attachments: [],
    },
  });
  const revealSavedFile = vi.fn().mockResolvedValue({ outcome: "shown" });
  Object.assign(window.nestor, {
    jobFinder: { getApplicationDetails, revealSavedFile },
  });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", {
    name: "Finish it in your own browser",
  });
  expect(getApplicationDetails).not.toHaveBeenCalled();
  fireEvent.click(
    within(card).getByRole("button", { name: "Open in my browser" }),
  );
  await within(card).findByText("Two weeks");
  expect(getApplicationDetails).toHaveBeenCalledExactlyOnceWith({
    id: claimed[0]!.id,
  });
  expect(
    within(card).getByRole("button", { name: /Copy answer sheet/ }),
  ).toBeTruthy();
  fireEvent.click(
    within(card).getByRole("button", { name: /Show in (folder|Finder)/ }),
  );
  expect(revealSavedFile).toHaveBeenCalledExactlyOnceWith(
    "/synthetic/sample.pdf",
  );
  fireEvent.click(within(card).getByRole("button", { name: "Open in Nestor" }));
  expect(run).toHaveBeenCalledWith("open_need", {
    id: task.id,
    browser: "nestor",
  });
});

it("keeps the saved answer and Undo when Apply fails after the transaction", async () => {
  const start = useWorkbench();
  const task = request(0, {
    key: "travel",
    prompt: "Can you travel?",
    input: "boolean",
    answerScope: "global",
  });
  start.mockRejectedValueOnce(new Error("Runner offline"));
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: task.prompt });
  fireEvent.click(within(card).getByRole("button", { name: "Yes" }));
  await screen.findByText(/Saved.*Apply couldn’t start.*Runner offline/);
  expect(applications.needsYou.findAnswer("travel")).toBe("Yes");
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByRole("article", { name: task.prompt });
  expect(applications.needsYou.findAnswer("travel")).toBeFalsy();
});

it("keeps an unfinished answer through a failed refresh and retries in place", async () => {
  useWorkbench();
  const task = request(0, { factKey: "notice" });
  show("/job-finder/actions");
  const input = await screen.findByRole("textbox", { name: task.prompt });
  fireEvent.change(input, { target: { value: "Two weeks" } });
  vi.spyOn(window.nestor.needsYou, "triage").mockRejectedValueOnce(
    new Error("Read failed"),
  );
  act(() => {
    request(1, { key: "city", prompt: "Current city", factKey: "city" });
  });
  await screen.findByText(/Couldn’t refresh Needs you.*Read failed/);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("textbox", { name: "Current city" });
  expect(screen.getByRole("textbox", { name: task.prompt })).toHaveProperty(
    "value",
    "Two weeks",
  );
});

it("opens the chosen role and retries an imported attachment without a second file picker", async () => {
  useWorkbench();
  const task = request(0, {
    key: "sample",
    input: "file",
    prompt: "Work sample",
  });
  request(1, { key: "sample", input: "file", prompt: "Work sample" });
  const openApplication = vi
    .fn()
    .mockResolvedValue({ opened: true, retained: true });
  const importCandidateAsset = vi.fn().mockResolvedValue({
    status: "imported",
    asset: { id: "sample-id", originalName: "work.pdf" },
  });
  Object.assign(window.nestor, {
    jobFinder: { openApplication, importCandidateAsset },
  });
  const run = window.nestor.needsYou.triage.bind(window.nestor.needsYou);
  let fail = true;
  Object.assign(window.nestor.needsYou, {
    triage: (
      name: Parameters<typeof run>[0],
      input: Parameters<typeof run>[1],
    ) => {
      if (name === "answer_needs_you_group" && fail) {
        fail = false;
        return Promise.reject(new Error("Save failed"));
      }
      return run(name, input);
    },
  });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: task.prompt });
  const role = claimed[1]!;
  fireEvent.change(within(card).getByRole("combobox", { name: "Role" }), {
    target: { value: String(role.id) },
  });
  fireEvent.click(within(card).getByRole("button", { name: "Open page" }));
  await waitFor(() =>
    expect(openApplication).toHaveBeenCalledExactlyOnceWith({ id: role.id }),
  );
  fireEvent.click(within(card).getByRole("button", { name: "Choose a file" }));
  await screen.findByText("Save failed");
  expect(importCandidateAsset.mock.calls).toMatchObject([
    [{ forJob: { jobId: String(role.jobId) } }],
  ]);
  await within(card).findByRole("button", { name: "Retry with work.pdf" });
  cleanup();
  show("/job-finder/actions");
  const reopened = await screen.findByRole("article", { name: task.prompt });
  expect(
    within(reopened).getByRole("combobox", { name: "Role" }),
  ).toHaveProperty("value", String(role.id));
  fireEvent.click(
    await within(reopened).findByRole("button", {
      name: "Retry with work.pdf",
    }),
  );
  await waitFor(() =>
    expect(applications.getApplication(role.id)?.state).toBe("queued"),
  );
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  expect(importCandidateAsset).toHaveBeenCalledOnce();
});

it("offers the recorded step and copyable answers for an in-app CAPTCHA without a new send action", async () => {
  useWorkbench();
  request(0, {
    kind: "captcha",
    key: "site_access",
    fieldKey: "site_access",
    prompt: "Complete the security check.",
    scope: { siteOrigin: "https://jobs.example.test" },
    pageUrl: "https://jobs.example.test/apply/0",
  });
  const getApplicationDetails = vi.fn().mockResolvedValue({
    application: applications.getApplication(claimed[0]!.id),
    handoffStep: { index: 4, total: 4 },
    reviewCard: {
      answers: [{ question: "Notice", answer: "Two weeks", source: "Profile" }],
      attachments: [],
    },
  });
  Object.assign(window.nestor, { jobFinder: { getApplicationDetails } });
  show("/job-finder/actions");
  const region = await screen.findByRole("region", { name: "Browser steps" });
  fireEvent.click(within(region).getByText("Answer sheet and résumé"));
  expect(await within(region).findByText("Two weeks")).toBeTruthy();
  expect(within(region).getByText(/Apply reached step 4 of 4/)).toBeTruthy();
  expect(within(region).getByRole("button", { name: /Copy answer sheet/ })).toBeTruthy();
  expect(within(region).queryByRole("button", { name: "It went through" })).toBeNull();
  expect(getApplicationDetails).toHaveBeenCalledExactlyOnceWith({ id: claimed[0]!.id });
});

it("opens a page step and checks it again from its card", async () => {
  useWorkbench();
  const captcha = request(0, {
    kind: "captcha",
    key: "captcha",
    prompt: "Solve the CAPTCHA",
    scope: { siteOrigin: "https://jobs.example.test" },
  });
  const run = vi.spyOn(window.nestor.needsYou, "run");
  show("/job-finder/actions");
  const region = await screen.findByRole("region", { name: "Browser steps" });
  fireEvent.click(within(region).getByRole("button", { name: "Open page" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("open_need", { id: captcha.id }),
  );
  await within(region).findByText(/Opened in Nestor’s browser/u);
  fireEvent.click(
    within(region).getByRole("button", { name: "Check again" }),
  );
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("check_need", { id: captcha.id }),
  );
  await within(region).findByText(/The site still needs the step/u);
});

it("retires page instructions as individual tabs and the whole browser close", async () => {
  useWorkbench();
  const tasks = [0, 1].map((index) =>
    request(index, {
      kind: "captcha",
      key: "check-" + index,
      prompt: "Check " + index,
      scope: { siteOrigin: "https://example.test" },
    }),
  );
  const state = (revision: number, opened: typeof tasks) => ({
    revision,
    tabs: opened.map((task) => ({
      id: "tab-" + task.id,
      handoffTaskId: task.id,
    })),
  });
  let notify!: (change: ReturnType<typeof state>) => void;
  const stop = vi.fn();
  const subscription = vi.fn((listener: typeof notify) => {
    notify = listener;
    return stop;
  });
  Object.assign(window.nestor, {
    browser: {
      getState: () => Promise.resolve(state(1, tasks)),
      onStateChanged: subscription,
    },
  });
  const view = show("/job-finder/actions");
  const region = await screen.findByRole("region", { name: "Browser steps" });
  for (const button of within(region).getAllByRole("button", {
    name: "Open page",
  }))
    fireEvent.click(button);
  const opened = /Opened in Nestor’s browser/u;
  await waitFor(() =>
    expect(within(region).getAllByText(opened)).toHaveLength(2),
  );
  act(() => notify(state(3, tasks.slice(1))));
  act(() => notify(state(2, tasks)));
  expect(within(region).getAllByText(opened)).toHaveLength(1);
  act(() => notify(state(4, [])));
  expect(within(region).queryByText(opened)).toBeNull();
  expect(within(region).getAllByText(/no longer open in Nestor/u)).toHaveLength(
    2,
  );
  expect(subscription).toHaveBeenCalledOnce();
  view.unmount();
  expect(stop).toHaveBeenCalledOnce();
});

it("keeps a queued browser check on its own card after the tab goes away", async () => {
  useWorkbench();
  for (const index of [0, 1]) {
    request(index, {
      kind: "captcha",
      key: "captcha-" + index,
      prompt: "Verify the page for role " + index,
      scope: { siteOrigin: "https://jobs.example.test" },
    });
  }
  const first = claimed[0]!;
  jobs
    .sql(
      `INSERT INTO application_details
    (application_id,attempt,resume_artifact_json,profile_digest,access_recheck)
    VALUES (?,?,'{}','test',2)`,
    )
    .run(first.id, first.attempt);
  show("/job-finder/actions");
  const region = await screen.findByRole("region", { name: "Browser steps" });
  expect(
    within(region).getByRole("button", { name: "Check queued" }),
  ).toHaveProperty("disabled", true);
  expect(
    within(region).getByRole("button", { name: "Check again" }),
  ).toHaveProperty("disabled", false);
  expect(within(region).getByRole("status").textContent).toContain(
    "Page check queued",
  );
  jobs
    .sql(
      "UPDATE application_details SET access_recheck=0 WHERE application_id=?",
    )
    .run(first.id);
  expect(
    applications.needsYou
      .triage()
      .onPage.flatMap((group) => group.items)
      .every((item) => !item.accessCheck),
  ).toBe(true);
});

it("shows an Apply failure instead of asking the person to repeat a page check", async () => {
  useWorkbench();
  request(0, {
    kind: "captcha",
    key: "captcha",
    prompt: "Confirm the browser check",
    scope: { siteOrigin: "https://jobs.example.test" },
  });
  const first = claimed[0]!;
  const retryApplication = vi.fn().mockResolvedValue(false);
  Object.assign(window.nestor, { jobFinder: { retryApplication } });
  applications.finishPreparation({
    id: first.id,
    attempt: first.attempt,
    state: "failed",
    error: "Original resume unavailable — import it again in Profile.",
  });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", {
    name: "Page check failed",
  });
  expect(within(card).getByRole("alert").textContent).toContain(
    "import it again in Profile",
  );
  expect(within(card).queryByText("Confirm the browser check")).toBeNull();
  expect(within(card).queryByText("Check again")).toBeNull();
  fireEvent.click(within(card).getByRole("button", { name: "Try again" }));
  expect(retryApplication).toHaveBeenCalledWith({ id: first.id });
  await within(card).findByText(/Apply couldn’t restart/u);
});

it("Profile › Answers applies a site-only saved answer everywhere, with Undo", async () => {
  const profile = createProfileStore(jobs);
  Object.assign(window.nestor.jobs, {
    run: (name: string, input: unknown) =>
      Promise.resolve(
        name === "get_profile"
          ? profile.overview()
          : name === "patch_profile"
            ? profile.patch(input as Parameters<typeof profile.patch>[0])
            : null,
      ),
  });
  useWorkbench();
  applications.needsYou.remember({
    key: "notice",
    prompt: "What is your notice period?",
    answer: "Four weeks",
    scope: { siteOrigin: "https://jobs.example.test" },
    input: "text",
    options: [],
  });
  render(
    <MemoryRouter>
      <ToastProvider>
        <ProfileAnswersTab />
      </ToastProvider>
    </MemoryRouter>,
  );
  const list = await screen.findByRole("list", { name: "Saved answers" });
  await within(list).findByText("jobs.example.test");
  fireEvent.click(
    within(list).getByRole("button", { name: "Apply everywhere" }),
  );
  await within(list).findByText("Every site");
  expect(applications.needsYou.listAnswers({ siteScoped: true }).total).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await within(list).findByText("jobs.example.test");

  fireEvent.change(screen.getByRole("textbox", { name: "Notice period" }), {
    target: { value: "One month" },
  });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Notice period" }), {
    key: "Enter",
  });
  await waitFor(() =>
    expect(profile.overview().fields["applicationFacts.noticePeriod"]).toBe(
      "One month",
    ),
  );
});

it("names the one Profile field a global answer fills, with a one-click opt-out instead of a field picker", async () => {
  useWorkbench();
  request(0, {
    key: "github",
    prompt: "GitHub profile",
    profileTarget: "githubUrl",
  });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: "GitHub profile" });
  // No Profile field picker on the card: just the field the model named.
  expect(within(card).queryByRole("combobox")).toBeNull();
  const note = card.querySelector("[data-profile-target]");
  expect(note?.textContent).toContain("Also updates GitHub in Profile.");
  fireEvent.change(within(card).getByRole("textbox"), {
    target: { value: "https://github.com/someone" },
  });
  const optOut = within(card).getByRole("button", {
    name: "Don’t update Profile",
  });
  fireEvent.click(optOut);
  expect(note?.textContent).toContain("GitHub in Profile stays as it is.");
  // The opt-out never saves by itself, even from the keyboard.
  fireEvent.keyDown(
    within(card).getByRole("button", { name: "Update GitHub too" }),
    { key: "Enter" },
  );
  expect(applications.needsYou.findAnswer("github")).toBeFalsy();
  fireEvent.keyDown(within(card).getByRole("textbox"), { key: "Enter" });
  await screen.findByText(/^Saved\. /u);
  expect(applications.needsYou.findAnswer("github")).toBe(
    "https://github.com/someone",
  );
  expect(createProfileStore(jobs).read().githubUrl).toBeNull();
});

it("Don’t ask again keeps the choice in Profile, continues the form, wakes Apply, and undoes in one click", async () => {
  const start = useWorkbench();
  ask(0, "retention", "Do you consent to 720-day data retention?", "boolean");
  show("/job-finder/actions");
  const card = await screen.findByRole("article", {
    name: "Do you consent to 720-day data retention?",
  });
  fireEvent.click(within(card).getByRole("button", { name: "Don’t ask again" }));
  await screen.findByText(/^Won’t ask again\. 1 application continues without it\./u);
  expect(start).toHaveBeenCalledTimes(1);
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued");
  const facts = () =>
    createProfileStore(jobs).read().applicationFacts?.standingFacts ?? [];
  expect(facts()).toEqual([
    expect.stringMatching(
      /^I chose not to answer "Do you consent to 720-day data retention\?"\. Don't ask me again\./u,
    ),
  ]);
  expect(applications.needsYou.counts().saved).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  expect(facts()).toEqual([]);
});

it("says nothing was skipped when every waiting application is running, and keeps the card", async () => {
  useWorkbench();
  ask(0, "travel", "Can you travel?", "boolean");
  jobs
    .sql("UPDATE applications SET state='running' WHERE id=?")
    .run(claimed[0]!.id);
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: "Can you travel?" });
  fireEvent.click(within(card).getByRole("button", { name: "Skip job" }));
  await screen.findByText(
    /Nothing skipped\. 1 application was left as it is/u,
  );
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("running");
  expect(screen.getByRole("article", { name: "Can you travel?" })).toBeTruthy();
});

it("a job site sign-in offers Park, not Skip", async () => {
  useWorkbench();
  const url = "https://board.example.test/search";
  const { id: site } = jobs
    .sql(
      `INSERT INTO job_sites (label, url, enabled, lane, health, sign_in_state, instruction_status)
       VALUES ('Board', ?, 0, 'auto', 'unknown', 'required', 'missing') RETURNING id`,
    )
    .get(url) as { id: number };
  const { id: task } = jobs
    .sql(
      `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
       VALUES ('sign_in', 'source-access', '', 'https://board.example.test', 'Sign in', 'text', '[]', ?) RETURNING id`,
    )
    .get(Date.now()) as { id: number };
  jobs
    .sql(
      "INSERT INTO source_needs_you (source_id, task_id, requested_url) VALUES (?, ?, ?)",
    )
    .run(site, task, url);
  show("/job-finder/actions");
  const region = await screen.findByRole("region", { name: "Browser steps" });
  expect(within(region).getByRole("button", { name: "Park" })).toBeTruthy();
  expect(within(region).queryByRole("button", { name: "Skip" })).toBeNull();
});

it("reports a failed external submission from the workbench for just that role", async () => {
  useWorkbench();
  const step = request(0, {
    kind: "other",
    fieldKey: "site_access",
    key: "site_access",
    scope: { siteOrigin: "https://jobs.example.test" },
    blockedUrl: "https://jobs.example.test/0",
    prompt: "Finish in your browser",
  });
  applications.block(claimed[0]!.id, claimed[0]!.attempt, "Browser refused");
  const reportApplicationSend = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const run = vi.spyOn(window.nestor.needsYou, "run");
  Object.assign(window.nestor, { jobFinder: { reportApplicationSend } });
  show("/job-finder/actions");
  const article = within(
    await screen.findByRole("article", {
      name: "Finish it in your own browser",
    }),
  );
  const failed = article.getByRole("button", { name: "It didn’t go through" });
  fireEvent.click(failed);
  await article.findByText(/already moved on/u);
  expect(applications.needsYou.details(step.id)?.task.id).toBe(step.id);
  expect(screen.queryByText(/Marked as not sent/)).toBeNull();
  fireEvent.click(failed);
  await screen.findByText(/Marked as not sent/);
  expect(reportApplicationSend.mock.calls).toEqual([
    [{ id: claimed[0]!.id, sent: false }],
    [{ id: claimed[0]!.id, sent: false }],
  ]);
  expect(
    run.mock.calls.some(
      ([name]) => name === "open_need" || name === "check_need",
    ),
  ).toBe(false);
});

it("I sent it says so when the application already moved on, instead of claiming Applied", async () => {
  useWorkbench();
  const step = request(0, {
    kind: "sign_in",
    key: "access:https://jobs.example.test",
    fieldKey: "site_access",
    prompt:
      "Open https://jobs.example.test/0 in Chrome. The site refused this browser.",
    scope: { siteOrigin: "https://jobs.example.test" },
    blockedUrl: "https://jobs.example.test/0",
  });
  applications.block(
    claimed[0]!.id,
    claimed[0]!.attempt,
    "The site refused this browser.",
  );
  Object.assign(window.nestor, {
    jobFinder: { reportApplicationSend: vi.fn(() => Promise.resolve(false)) },
  });
  show("/job-finder/actions");
  const article = await screen.findByRole("article", {
    name: "Finish it in your own browser",
  });
  fireEvent.click(within(article).getByRole("button", { name: "I sent it" }));
  await within(article).findByText(/already moved on/u);
  expect(screen.queryByText("Moved to Applied.")).toBeNull();
  expect(applications.needsYou.details(step.id)?.task.id).toBe(step.id);
});

it("marks a question its forms will re-read with a newer answer, after the ones only the person can settle", async () => {
  useWorkbench();
  const answered = request(0, {
    key: "relocate",
    prompt: "Are you willing to relocate?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "global",
  });
  request(1, {
    key: "move",
    prompt: "Would you move for this job?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  applications.needsYou.answerGroup({
    taskIds: [answered.id],
    answer: "Yes",
    answerScope: "global",
  });
  // The model's review names the form the new fact may answer.
  const review = applications.factsRecheck.review(Date.now() + 60_000)!;
  applications.factsRecheck.record(review.revision, review.considered, [
    claimed[1]!.id,
  ]);
  request(2, {
    key: "start",
    prompt: "When can you start?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  show("/job-finder/actions");
  const answerOnce = await screen.findByRole("region", { name: "Answer once" });
  const cards = within(answerOnce).getAllByRole("article");
  expect(
    cards.map((card) => within(card).getByRole("heading").textContent),
  ).toEqual(["When can you start?", "Would you move for this job?"]);
  expect(
    within(cards[1]!).getByText(
      "Rechecking with your saved answers before asking you",
    ),
  ).toBeTruthy();
  expect(
    within(cards[0]!).queryByText(
      "Rechecking with your saved answers before asking you",
    ),
  ).toBeNull();
});

it("starts a question no model labeled on the employer that asked it, says where it is kept, and answers only that employer", async () => {
  const start = useWorkbench();
  const asked = [0, 1, 2].map((index) =>
    request(index, {
      key: `history-${index}`,
      prompt: "Have you previously worked at this company?",
      input: "choice",
      options: ["Yes", "No"],
    }),
  );
  show("/job-finder/actions");
  const answerOnce = await screen.findByRole("region", { name: "Answer once" });
  const card = within(
    within(answerOnce).getByRole("article", {
      name: "Have you previously worked at this company?",
    }),
  );
  expect(
    card
      .getByRole("button", { name: "Company or role only" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    card.getByRole<HTMLSelectElement>("combobox", {
      name: "Company or role",
    }).selectedOptions[0]?.textContent,
  ).toMatch(/^Employer 0 · Engineer 0/u);
  expect(
    card.getByText(
      "Also kept in your Profile as asked by Employer 0. Other applications use it only where it is equally true.",
    ),
  ).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "Yes" }));
  const states = () =>
    claimed.map((a) => applications.getApplication(a.id)?.state);
  await waitFor(() =>
    expect(states()).toEqual(["queued", "needs_you", "needs_you"]),
  );
  expect(start).toHaveBeenCalledTimes(1);
  for (const task of asked.slice(1))
    expect(applications.needsYou.details(task.id)?.task.id).toBe(task.id);
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts,
  ).toEqual([
    'Asked by Employer 0 for Engineer 0: "Have you previously worked at this company?" (choices: Yes | No) — answered: Yes',
  ]);
});

it("renders eligibility-conflict counts, continues matching picks only, and supports one Undo and a separate Skip", async () => {
  const start = useWorkbench();
  const preferences = createPreferencesStore(jobs);
  const prompt0 = "UK work permit required for Employer 0. Apply anyway?";
  const prompt1 = "German C1 required for Employer 1. Apply anyway?";
  const task0 = request(0, {
    key: eligibilityConflictConfirmKey(claimed[0]!.id),
    fieldKey: eligibilityConflictConfirmKey(claimed[0]!.id),
    prompt: prompt0,
    input: "choice",
    options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
    reusePrompt: false,
    answerScope: "employer",
    askReason: {
      kind: "no_source",
      check: "eligibility_conflict_confirmation",
      detail: "UK right to work required.",
      eligibilityConflict: {
        kind: "work_authorization",
        requirement: "UK right to work required.",
        applicantFact: "I have a work permit for Portugal only.",
      },
    },
  });
  const task1 = request(1, {
    key: eligibilityConflictConfirmKey(claimed[1]!.id),
    fieldKey: eligibilityConflictConfirmKey(claimed[1]!.id),
    prompt: prompt1,
    input: "choice",
    options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
    reusePrompt: false,
    answerScope: "employer",
    askReason: {
      kind: "no_source",
      check: "eligibility_conflict_confirmation",
      detail: "Fluent German required.",
      eligibilityConflict: { kind: "language", requirement: "Fluent German required." },
    },
  });
  const permitKey = eligibilityConflictConfirmKey(claimed[2]!.id);
  const task2 = request(2, {
    key: permitKey,
    fieldKey: permitKey,
    prompt: "Employer 2 requires UK work authorization. Apply anyway?",
    input: "choice",
    options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
    reusePrompt: false,
    answerScope: "employer",
    askReason: {
      kind: "no_source",
      check: "eligibility_conflict_confirmation",
      detail: "Permit required.",
      eligibilityConflict: { kind: "work_authorization", requirement: "Permit required." },
    },
  });
  show("/job-finder/actions");

  // A confirmation is a decision, separate from writing and sharing answers.
  expect(screen.queryByRole("region", { name: "Answer once" })).toBeNull();
  const card0 = within(await screen.findByRole("article", { name: prompt0 }));
  expect(screen.getByRole("region", { name: "Eligibility decisions" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Write or upload" })).toBeNull();
  expect(card0.getByRole("heading", {name: /Employer 0 · Engineer 0/u})).toBeTruthy();
  expect(card0.getByText("UK right to work required.")).toBeTruthy();
  expect(card0.getByText(/I have a work permit for Portugal only/u)).toBeTruthy();
  expect(card0.queryByText(/Only for Employer 0/u)).toBeNull();
  expect(card0.getAllByRole("button", { name: /^Skip/u })).toHaveLength(1);
  expect(
    card0.getByText(
      "“Always” continues 2 waiting work-permit jobs (Employer 0, Employer 2). " +
        "Jobs you pick later with any residence, work-permit or language requirement you don’t meet continue too. " +
        "Change it in Settings › Applying.",
    ),
  ).toBeTruthy();
  // Eligibility decisions are choices about applying, not employer answers.
  expect(screen.queryByRole("button", { name: /^For one employer/u })).toBeNull();
  expect(within(screen.getByRole("article", { name: prompt1 })).getByRole("button", {
    name: "Always apply · Continue 1 job",
  })).toBeTruthy();
  expect(card0.queryByRole("button", { name: "All matching forms" })).toBeNull();
  expect(
    card0.queryByRole("button", { name: "Company or role only" }),
  ).toBeNull();
  expect(card0.queryByRole("combobox", { name: "Company or role" })).toBeNull();
  expect(
    card0.getByRole("button", { name: ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER }),
  ).toBeTruthy();

  // These two work-permit choices are separate from the language question.
  fireEvent.click(
    card0.getByRole("button", {
      name: "Always apply · Continue 2 jobs",
    }),
  );
  await waitFor(() =>
    expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued"),
  );
  expect(start).toHaveBeenCalledTimes(1);
  expect(applications.isEligibilityConflictConfirmed(claimed[0]!.id)).toBe(true);
  expect(applications.isEligibilityConflictConfirmed(claimed[2]!.id)).toBe(true);
  expect(applications.getApplication(claimed[2]!.id)?.state).toBe("queued");
  expect(applications.needsYou.details(task2.id)).toBeNull();
  expect(applications.isEligibilityConflictConfirmed(claimed[1]!.id)).toBe(
    false,
  );
  expect(applications.getApplication(claimed[1]!.id)?.state).toBe("needs_you");
  expect(applications.needsYou.details(task1.id)).not.toBeNull();
  expect(
    AiBehaviorPreferenceSchema.parse(
      preferences.settings.read().aiBehavior ?? {},
    ).applying.eligibilityConflictBehavior,
  ).toBe("always_apply");
  // The toast names the breadth and where to change it.
  expect(
    await screen.findByText("Always apply is on. 2 waiting jobs confirmed."),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /Jobs you pick later with a residence, work-permit or language requirement continue too, with your true details\. Change it in Settings › Applying\./u,
    ),
  ).toBeTruthy();

  // Undo reverts the setting and reopens both work-permit choices.
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(
      AiBehaviorPreferenceSchema.parse(
        preferences.settings.read().aiBehavior ?? {},
      ).applying.eligibilityConflictBehavior,
    ).toBe("ask_once"),
  );
  expect(applications.isEligibilityConflictConfirmed(claimed[0]!.id)).toBe(
    false,
  );
  expect(applications.needsYou.details(task0.id)).not.toBeNull();
  expect(applications.needsYou.details(task2.id)).not.toBeNull();
  expect(applications.isEligibilityConflictConfirmed(claimed[2]!.id)).toBe(false);

  // Clicking "Skip this job" on card 1 skips ONLY application 1.
  const card1 = within(await screen.findByRole("article", { name: prompt1 }));
  fireEvent.click(
    card1.getByRole("button", { name: ELIGIBILITY_CONFLICT_SKIP_ANSWER }),
  );
  await waitFor(() =>
    expect(applications.getApplication(claimed[1]!.id)?.state).toBe("skipped"),
  );
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  expect(applications.getApplication(claimed[2]!.id)?.state).toBe("needs_you");
});

it("explains a pending eligibility decision after Always apply is turned on", async () => {
  const key = eligibilityConflictConfirmKey(claimed[0]!.id);
  const task = request(0, {
    key,
    prompt: "Work permit required. Apply anyway?",
    input: "choice",
    options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
    answerScope: "employer",
    reusePrompt: false,
    askReason: {
      kind: "no_source",
      check: "eligibility_conflict_confirmation",
      detail: "Work permit required.",
      eligibilityConflict: {
        kind: "work_authorization",
        requirement: "Work permit required.",
      },
    },
  });
  createPreferencesStore(jobs).settings.patch({
    fields: { "aiBehavior.applying.eligibilityConflictBehavior": "always_apply" },
  });

  show(itemDetailsRoute(task.id));
  expect(
    await screen.findByText(/“Ask for each job” was on when Nestor paused/u),
  ).toBeTruthy();
  expect(screen.queryByText(/your setting asks once/u)).toBeNull();
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("needs_you");
  expect(applications.isEligibilityConflictConfirmed(claimed[0]!.id)).toBe(false);
});

it("continues both work permits in the list view with the displayed count", async () => {
  const start = useWorkbench();
  const tasks = [0, 1].map((i) => {
    const key = eligibilityConflictConfirmKey(claimed[i]!.id);
    return request(i, {
      key,
      fieldKey: key,
      prompt: `Work permit required for Employer ${i}. Apply anyway?`,
      input: "choice",
      options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
      answerScope: "employer",
      reusePrompt: false,
      askReason: {
        kind: "no_source",
        detail: "Work permit required.",
        eligibilityConflict: { kind: "work_authorization", requirement: "Work permit required." },
      },
    });
  });
  show(itemDetailsRoute(tasks[0]!.id));
  fireEvent.click(await screen.findByText("Always apply · Continue 2 jobs"));
  fireEvent.click(await screen.findByRole("button", { name: "Always apply · Continue 2 jobs" }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  for (const task of tasks) expect(applications.needsYou.details(task.id)).toBeNull();
  expect(jobs.sql("SELECT answer FROM needs_you WHERE id=?").get(tasks[1]!.id)?.answer)
    .toBe(ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER);
});

// ── Answers kept for one employer ─────────────────────────────────────────

function employerAnswer(index: number) {
  const row = claimed[index]!;
  const result = applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "prior",
    key: "prior",
    scope: { siteOrigin: "https://jobs.example.test" },
    prompt: "Have you previously worked at this company?",
    kind: "question",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "employer",
  });
  if (result.status !== "needs_you") throw new Error("Missing question");
  applications.needsYou.answerGroup({
    taskIds: [result.task.id],
    applicationIds: [row.id],
    answerScope: "employer",
    answer: "Yes",
  });
  return result.task;
}

it("Profile › Answers shows an answer kept for one employer, corrects it for later forms with Undo, and withdraws it", async () => {
  const profile = createProfileStore(jobs);
  Object.assign(window.nestor.jobs, {
    run: (name: string) =>
      Promise.resolve(name === "get_profile" ? profile.overview() : null),
  });
  useWorkbench();
  const task = employerAnswer(0);
  render(
    <MemoryRouter>
      <ToastProvider>
        <ProfileAnswersTab />
      </ToastProvider>
    </MemoryRouter>,
  );
  // The every-site list is empty but no longer says nothing is kept.
  await screen.findByText(
    "No answer saved for any employer yet. Answers kept for one employer are below.",
  );
  const list = await screen.findByRole("list", {
    name: "Answers kept for one employer",
  });
  const item = list.querySelector(`[data-employer-answer="${task.id}"]`)!;
  expect(within(item as HTMLElement).getByText("Employer 0")).toBeTruthy();
  expect(
    within(item as HTMLElement).getByText("Every role at Employer 0"),
  ).toBeTruthy();
  expect(
    within(item as HTMLElement).getByText(/^Answered “Yes” .* for Engineer 0$/u),
  ).toBeTruthy();

  fireEvent.click(
    within(item as HTMLElement).getByRole("button", {
      name: /Have you previously worked at this company\?/u,
    }),
  );
  fireEvent.click(within(item as HTMLElement).getByRole("button", { name: "No" }));
  fireEvent.click(within(item as HTMLElement).getByRole("button", { name: "Save" }));
  await screen.findByText("Saved for later forms.");
  await within(list).findByText(/^Changed to “No” /u);
  expect(applications.needsYou.employerAnswers({}).rows[0]).toMatchObject({
    answer: "No",
    originalAnswer: "Yes",
  });
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(applications.needsYou.employerAnswers({}).rows[0]).toMatchObject({
      answer: "Yes",
      editedAt: null,
    }),
  );

  const again = await waitFor(
    () => list.querySelector(`[data-employer-answer="${task.id}"]`)!,
  );
  fireEvent.click(
    within(again as HTMLElement).getByRole("button", {
      name: /Have you previously worked at this company\?/u,
    }),
  );
  fireEvent.click(
    within(again as HTMLElement).getByRole("button", { name: "Withdraw" }),
  );
  await screen.findByText("Withdrawn from later forms.");
  // Listed apart, under Withdrawn: no later form uses it.
  const withdrawnList = await screen.findByRole("list", {
    name: "Withdrawn answers",
  });
  expect(
    withdrawnList
      .querySelector(`[data-employer-answer="${task.id}"]`)
      ?.getAttribute("data-employer-answer-use"),
  ).toBe("withdrawn");
  expect(
    within(withdrawnList).getByText(/^Withdrawn from later forms /u),
  ).toBeTruthy();
  expect(
    screen.getByText(/^No later form uses any of them/u),
  ).toBeTruthy();
  expect(
    document.querySelector("[data-employer-answers-count]")?.textContent,
  ).toBe("0 · 1 withdrawn");
  expect(applications.needsYou.fieldAnswer(claimed[0]!.id, "prior")?.answer).toBe(
    "Yes",
  );
});

it("Needs you › Saved answers counts and lists answers kept for one employer apart from saved answers", async () => {
  useWorkbench();
  employerAnswer(1);
  show(SAVED_ROUTE);
  await screen.findByText("No answers saved for any employer");
  const list = await screen.findByRole("list", {
    name: "Answers kept for one employer",
  });
  expect(within(list).getByText("Employer 1")).toBeTruthy();
  expect(
    await screen.findByRole("button", { name: "Saved answers 1" }),
  ).toBeTruthy();
  // The header counts the same answers as the tab and the lists below.
  await waitFor(() =>
    expect(document.querySelector("[data-saved-summary]")?.textContent).toBe(
      "1 saved answer · 0 for any employer · 1 kept for one employer",
    ),
  );
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter Needs you" }), {
    target: { value: "Employer 2" },
  });
  await screen.findByText("No answer kept for one employer matches.");
});

it("Needs you › Saved answers never counts a withdrawn answer as one later forms use", async () => {
  useWorkbench();
  const kept = employerAnswer(1);
  const withdrawn = employerAnswer(2);
  applications.needsYou.changeEmployerAnswer({
    taskId: withdrawn.id,
    use: "withdrawn",
  });
  show(SAVED_ROUTE);
  expect(
    await screen.findByRole("button", { name: "Saved answers 1" }),
  ).toBeTruthy();
  await waitFor(() =>
    expect(document.querySelector("[data-saved-summary]")?.textContent).toBe(
      "1 saved answer · 0 for any employer · 1 kept for one employer · 1 withdrawn",
    ),
  );
  const inUse = await screen.findByRole("list", {
    name: "Answers kept for one employer",
  });
  expect(inUse.querySelector(`[data-employer-answer="${kept.id}"]`)).toBeTruthy();
  expect(inUse.querySelector(`[data-employer-answer="${withdrawn.id}"]`)).toBeNull();
  const away = await screen.findByRole("list", { name: "Withdrawn answers" });
  expect(away.querySelector(`[data-employer-answer="${withdrawn.id}"]`)).toBeTruthy();
});

it("shows every role an employer answer reached, in order, with what each was sent", () => {
  const row: EmployerAnswer = {
    taskId: 7,
    employer: "Rosa Software",
    roles: [
      {
        applicationId: 1,
        jobId: 1,
        title: "Backend Engineer",
        sentAt: "2026-12-01T10:00:00.000Z",
        recordedAnswer: "Yes",
      },
    ],
    laterRoles: [
      {
        applicationId: 2,
        jobId: 2,
        title: "Platform Engineer",
        company: "Rosa Software",
        answer: "Yes",
        sentAt: "2026-12-02T10:00:00.000Z",
      },
      {
        applicationId: 4,
        jobId: 4,
        title: "QA Engineer",
        company: "Rosa Software",
        answer: "No",
        sentAt: null,
      },
      {
        applicationId: 3,
        jobId: 3,
        title: "Data Engineer",
        company: "Rosa Software",
        answer: "No",
        sentAt: "2026-12-05T10:00:00.000Z",
      },
    ],
    changes: [
      { at: "2026-12-03T10:00:00.000Z", answer: "No", use: "employer" },
      { at: "2026-12-06T10:00:00.000Z", answer: "No", use: "withdrawn" },
    ],
    prompt: "Have you previously worked at this company?",
    input: "boolean",
    options: ["Yes", "No"],
    siteOrigin: "https://jobs.example.test",
    country: "",
    answer: "No",
    originalAnswer: "Yes",
    answeredAt: "2026-11-30T10:00:00.000Z",
    use: "withdrawn",
    originalUse: "employer",
    editedAt: "2026-12-06T10:00:00.000Z",
  };
  const day = (iso: string) => formatDate(iso);
  expect(employerAnswerHistory(row)).toEqual([
    `Answered “Yes” ${day("2026-11-30T10:00:00.000Z")} for Backend Engineer`,
    `Backend Engineer sent ${day("2026-12-01T10:00:00.000Z")} with “Yes”`,
    `Used for Platform Engineer: sent ${day("2026-12-02T10:00:00.000Z")} with “Yes”`,
    `Changed to “No” ${day("2026-12-03T10:00:00.000Z")}`,
    `Used for Data Engineer: sent ${day("2026-12-05T10:00:00.000Z")} with “No”`,
    `Withdrawn from later forms ${day("2026-12-06T10:00:00.000Z")}`,
    "Used for QA Engineer: filled “No”, not sent",
  ]);
  // A role sent without a record naming the answer states no answer.
  expect(
    employerAnswerHistory({
      ...row,
      roles: [{ ...row.roles[0]!, recordedAnswer: null }],
      laterRoles: [],
      changes: [],
      editedAt: null,
    }),
  ).toEqual([
    `Answered “Yes” ${day("2026-11-30T10:00:00.000Z")} for Backend Engineer`,
    `Backend Engineer sent ${day("2026-12-01T10:00:00.000Z")}`,
  ]);
});

it.each(["list", "workbench"])(
  "shows all partial recipients and clears them on Undo from %s",
  async (view) => {
    useWorkbench();
    Object.assign(window.nestor, {
      jobFinder: {
        applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
          Promise.resolve(applications.forJobs(jobIds)),
      },
    });
    if (view === "list") claimed = claimJobs(2, "Acme");
    const prompt = "How many employers have you had since graduation?";
    for (const index of [0, 1]) {
      request(index, {
        key: `graduate_${index}`,
        input: "choice",
        reusePrompt: true,
        ...(view === "workbench" ? { answerScope: "global" as const } : {}),
        prompt,
        options: Array.from({ length: view === "list" ? 11 : 4 }, (_, i) => String(i)).slice(index),
        scope: { siteOrigin: "https://jobs.example.test" },
      });
      request(index, { key: `other_${index}`, prompt: `Another question ${index}?` });
    }
    show(`/job-finder/actions?view=${view}`);
    if (view === "list") {
      const cards = await screen.findAllByRole("button", { name: /How many employers/ });
      fireEvent.click(cards.find((card) => card.textContent?.includes("Engineer 0")) ?? cards[0]!);
      fireEvent.click(await screen.findByRole("radio", { name: "3" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Remember for matching questions" }));
      fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    } else {
      const card = within(await screen.findByRole("article", { name: prompt }));
      fireEvent.click(card.getByRole("button", { name: "3" }));
    }
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(applications.needsYou.waitingQuestions()).toHaveLength(2);
    expect(applications.needsYou.answerProgress()).toHaveLength(0);
    const progress = await screen.findByRole("region", {
      name: "Applications continued from Needs you",
    });
    await within(progress).findByText("2 applications");
    fireEvent.click(undo);
    await screen.findByText("Undone.");
    expect(applications.needsYou.waitingQuestions()).toHaveLength(4);
    expect(document.querySelector("[data-answer-progress]")).toBeNull();
  },
);

it("shows which role omits zero before saving a shared answer", async () => {
  useWorkbench();
  const options = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10+"];
  const prompt = "How many employers have you had since graduation?";
  for (const index of [0, 1]) {
    request(index, {
      key: `graduate_${index}`,
      factKey: "employers_after_graduation",
      input: "choice",
      answerScope: "global",
      prompt,
      options: options.slice(index),
    });
  }
  show("/job-finder/actions");
  const card = within(await screen.findByRole("article", { name: prompt }));
  expect(card.getByText("1 application doesn’t offer “0”.")).toBeTruthy();
  const summary = card.getByText("Compare 2 versions");
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  const details = within(summary.closest("details")!);
  expect(details.getByText(options.join(" · ")).parentElement?.textContent).toContain("Employer 0");
  expect(details.getByText(options.slice(1).join(" · ")).parentElement?.textContent).toContain("Employer 1");
  fireEvent.change(card.getByRole("combobox", { name: prompt }), { target: { value: "0" } });
  expect(card.getByText("1 application doesn’t offer “0”.")).toBeTruthy();
  fireEvent.change(card.getByRole("combobox", { name: prompt }), { target: { value: "3" } });
  expect(card.getByText("Both applications offer “3”.")).toBeTruthy();
  expect(card.queryByText(/doesn’t offer/)).toBeNull();
  expect(applications.needsYou.counts().saved).toBe(0);
  fireEvent.click(card.getByRole("button", { name: "Company or role only" }));
  fireEvent.change(card.getByRole("combobox", { name: "Company or role" }), {
    target: { value: String(claimed[1]!.id) },
  });
  fireEvent.change(card.getByRole("combobox", { name: prompt }), { target: { value: "0" } });
  expect(card.queryByRole("button", { name: "Save answer" })).toBeNull();
  expect(card.getByText(/The question will stay open/)).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "Save for recheck" }));
  await screen.findByText(/Saved for recheck. No question was answered/);
  expect(applications.needsYou.waitingQuestions()).toHaveLength(2);
  expect(applications.needsYou.answerProgress()).toEqual([]);
  expect(document.querySelector("[data-answer-progress]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Undone.");
});

it("keeps each employer's wording visible on a shared text question", async () => {
  useWorkbench();
  const lead = request(0, { key: "proposal", prompt: "Which project are you proud of?" });
  request(1, {
    key: "example",
    prompt: "What did you personally build for that project?",
    existingQuestionId: lead.id,
  });
  show("/job-finder/actions");
  const card = within(await screen.findByRole("article", { name: lead.prompt }));
  const summary = card.getByText("Compare 2 versions");
  fireEvent.click(summary);
  const second = card.getByText("What did you personally build for that project?");
  expect(second.closest("li")?.textContent).toContain("Employer 1");
});

it("keeps Workbench uncertain sends collapsed while open questions wait and demotes Check with AI after an unclear check", async () => {
  useWorkbench();
  request(0, { key: "notice", factKey: "notice" });
  const checkedRow = {
    ...claimed[1]!,
    state: "uncertain" as const,
    uncertainSendCount: 1,
    receiptCheck: {
      checkedAt: "2026-12-15T10:00:00.000Z",
      outcome: "outcome_uncertain" as const,
      automatic: true,
      investigations: [
        { channel: "employer_site" as const, result: "no_confirmation" as const },
        { channel: "mailbox" as const, result: "no_confirmation" as const },
      ],
    },
    receiptCheckNote: "No confirmation email found.",
  };
  const uncheckedRow = {
    ...claimed[2]!,
    state: "uncertain" as const,
    uncertainSendCount: 1,
  };
  const checkUncertainSend = vi.fn().mockResolvedValue({
    checked: true,
    state: "uncertain" as const,
    outcome: "outcome_uncertain" as const,
    summary: "Still no confirmation found.",
  });
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: ({ state }: { state: string }) =>
        Promise.resolve({
          rows: state === "uncertain" ? [checkedRow, uncheckedRow] : [],
          nextCursor: null,
        }),
      checkUncertainSend,
      resolveUncertainSend: vi.fn().mockResolvedValue(true),
    },
  });
  show("/job-finder/actions");
  await screen.findByRole("article", { name: "What is your notice period?" });
  const card = await screen.findByRole("region", {
    name: "Check uncertain sends",
  });
  // Collapsed by default while open questions wait so questions stay above the fold.
  expect(card.getAttribute("data-needs-uncertain-compact")).toBe("true");
  expect(within(card).queryByRole("list")).toBeNull();
  expect(within(card).getByText("Check uncertain sends (2)")).toBeTruthy();

  // One click expands all receipts.
  fireEvent.click(within(card).getByRole("button", { name: "Show receipts" }));
  const checkedItem = card.querySelector<HTMLElement>(
    `[data-uncertain-application-id="${checkedRow.id}"]`,
  )!;
  const checkedButtons = within(checkedItem)
    .getAllByRole("button")
    .map((button) => button.textContent?.trim());
  // Every row keeps one button order; a checked row only dims Check with AI.
  expect(checkedButtons).toEqual([
    "Check with AI",
    "Open in Applications",
    "Sent",
    "Not sent",
  ]);
  expect(
    within(checkedItem)
      .getByRole("button", { name: "Check with AI" })
      .getAttribute("data-ai-check-demoted"),
  ).toBe("true");

  // An unchecked row shows the same order with Check with AI at full weight,
  // and an unclear check dims it in place instead of moving it.
  const uncheckedItem = card.querySelector<HTMLElement>(
    `[data-uncertain-application-id="${uncheckedRow.id}"]`,
  )!;
  expect(
    within(uncheckedItem)
      .getAllByRole("button")
      .map((button) => button.textContent?.trim()),
  ).toEqual(["Check with AI", "Open in Applications", "Sent", "Not sent"]);
  expect(
    within(uncheckedItem)
      .getByRole("button", { name: "Check with AI" })
      .getAttribute("data-ai-check-demoted"),
  ).toBeNull();
  fireEvent.click(
    within(uncheckedItem).getByRole("button", { name: "Check with AI" }),
  );
  await waitFor(() =>
    expect(
      within(uncheckedItem)
        .getByRole("button", { name: "Check with AI" })
        .getAttribute("data-ai-check-demoted"),
    ).toBe("true"),
  );
  expect(
    within(uncheckedItem)
      .getAllByRole("button")
      .map((button) => button.textContent?.trim()),
  ).toEqual(["Check with AI", "Open in Applications", "Sent", "Not sent"]);
  // Open in Applications looks the same on a checked and an unchecked row.
  expect(
    within(checkedItem).getByRole("button", { name: "Open in Applications" })
      .className,
  ).toBe(
    within(uncheckedItem).getByRole("button", { name: "Open in Applications" })
      .className,
  );
});

it("checks one uncertain send without locking the other rows or the card controls", async () => {
  useWorkbench();
  request(0, { key: "notice", factKey: "notice" });
  const rowA = {
    ...claimed[1]!,
    state: "uncertain" as const,
    uncertainSendCount: 1,
  };
  const rowB = {
    ...claimed[2]!,
    state: "uncertain" as const,
    uncertainSendCount: 1,
  };
  const pendingChecks = new Map<
    number,
    (value: {
      checked: true;
      state: "uncertain";
      outcome: "outcome_uncertain";
      summary: string;
    }) => void
  >();
  const checkUncertainSend = vi.fn(
    ({ id }: { id: number }) =>
      new Promise((resolve) => {
        pendingChecks.set(id, resolve);
      }),
  );
  Object.assign(window.nestor, {
    jobFinder: {
      listApplications: ({ state }: { state: string }) =>
        Promise.resolve({
          rows: state === "uncertain" ? [rowA, rowB] : [],
          nextCursor: null,
        }),
      checkUncertainSend,
      resolveUncertainSend: vi.fn().mockResolvedValue(true),
    },
  });
  show("/job-finder/actions");
  await screen.findByRole("article", { name: "What is your notice period?" });
  const card = await screen.findByRole("region", {
    name: "Check uncertain sends",
  });
  fireEvent.click(within(card).getByRole("button", { name: "Show receipts" }));
  const isLocked = (button: HTMLElement) =>
    (button as HTMLButtonElement).disabled ||
    button.getAttribute("aria-disabled") === "true";
  const itemA = card.querySelector<HTMLElement>(
    `[data-uncertain-application-id="${rowA.id}"]`,
  )!;
  const itemB = card.querySelector<HTMLElement>(
    `[data-uncertain-application-id="${rowB.id}"]`,
  )!;

  fireEvent.click(within(itemA).getByRole("button", { name: "Check with AI" }));
  await waitFor(() =>
    expect(
      within(itemA)
        .getByRole("button", { name: "Check with AI" })
        .getAttribute("aria-busy"),
    ).toBe("true"),
  );
  // Row A's own answers wait for its check.
  for (const name of ["Sent", "Not sent"]) {
    expect(isLocked(within(itemA).getByRole("button", { name }))).toBe(true);
  }
  // Row B, every Open in Applications and Hide receipts stay usable.
  for (const name of [
    "Check with AI",
    "Open in Applications",
    "Sent",
    "Not sent",
  ]) {
    expect(isLocked(within(itemB).getByRole("button", { name }))).toBe(false);
  }
  expect(
    isLocked(
      within(itemA).getByRole("button", { name: "Open in Applications" }),
    ),
  ).toBe(false);
  expect(
    isLocked(within(card).getByRole("button", { name: "Hide receipts" })),
  ).toBe(false);

  // A second row can be checked while the first is still running.
  fireEvent.click(within(itemB).getByRole("button", { name: "Check with AI" }));
  await waitFor(() =>
    expect(checkUncertainSend.mock.calls).toEqual([
      [{ id: rowA.id }],
      [{ id: rowB.id }],
    ]),
  );
  await act(async () => {
    for (const resolve of pendingChecks.values())
      resolve({
        checked: true,
        state: "uncertain",
        outcome: "outcome_uncertain",
        summary: "Still no confirmation found.",
      });
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(isLocked(within(itemA).getByRole("button", { name: "Sent" }))).toBe(
      false,
    ),
  );
});

it("keeps per-source captcha verification separate from sign-in on the same host with honest list labels", async () => {
  const sites = createJobSitesStore(jobs);
  const access = createSourceAccessStore(jobs);
  const protectedSite = sites.add({
    text: "https://board.example.test/protected-jobs",
  }).firstAddedId!;
  const signInSite = sites.add({
    text: "https://board.example.test/member-jobs",
  }).firstAddedId!;
  sites.update({ id: protectedSite, label: "Protected Feed" });
  sites.update({ id: signInSite, label: "Member Feed" });

  access.request(
    protectedSite,
    "Protected Feed: Finish the Cloudflare security check.",
    "captcha",
  );
  access.request(signInSite, "Member Feed: Sign in to view postings.", "sign_in");

  show("/job-finder/actions?view=list");

  expect(
    await screen.findByRole("button", { name: "2 job sites need you" }),
  ).toBeTruthy();
  expect(screen.getByText("Verify Protected Feed", { selector: "strong" })).toBeTruthy();
  expect(screen.getByText("Sign in to Member Feed", { selector: "strong" })).toBeTruthy();
  expect(screen.getByText("Security check blocked search")).toBeTruthy();
});
