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
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApplicationDetails, FoundJob } from "@nestor/contracts";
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
import { createNeedsYouTriageRunner } from "../../../../main/routes/needs-you-triage";
import { SourceNeedPane } from "./source-need-pane";
import { workThrough } from "./work-through";
import {
  createJobSitesStore,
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

let jobs: JobStore;
let applications: ApplicationStore;
let claimed: NonNullable<ReturnType<ApplicationStore["claimNext"]>>[];
beforeEach(() => {
  jobs = openJobStore(":memory:");
  const { added } = jobs.saveFoundJobs({
    searchId: null,
    jobs: Array.from(
      { length: 3 },
      (_, i): FoundJob => ({
        title: `Engineer ${i}`,
        company: `Employer ${i}`,
        location: "Remote",
        workModes: ["remote"],
        url: `https://jobs.example.test/${i}`,
        applyUrl: null,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: String(i),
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
  applications = createApplicationStore(jobs);
  applications.applyJobs({ selection: { ids: added } });
  claimed = [
    applications.claimNext()!,
    applications.claimNext()!,
    applications.claimNext()!,
  ];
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
  expect(screen.queryByText("Save this answer for next time")).toBeNull();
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
  expect(screen.queryByText("Save this answer for next time")).toBeNull();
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
  // Its own collection, beside a count that agrees with the tab.
  expect(screen.getByText("Ready to send · 1")).toBeTruthy();
  expect(screen.getByText("Nothing needs you · 1 ready to send")).toBeTruthy();
  expect(screen.getByRole("button", { name: "All items 0" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review and send" }));
  await waitFor(() => expect(openApplication).toHaveBeenCalledWith({ id: 31 }));
  openApplication.mockClear();
  // A question appears: the form stays listed below, not counted.
  act(() => {
    ask(0);
  });
  await screen.findByText("What is your notice period?");
  expect(screen.getByText("Ready to send · 1")).toBeTruthy();
  expect(screen.getByText("1 item needs you · 1 ready to send")).toBeTruthy();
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
  Object.assign(window.nestor, {
    tracker: { run: tracker, exportCsv: vi.fn() },
    jobFinder: {
      listApplications: (input: { state?: "ready" }) =>
        Promise.resolve(applications.listApplications(input)),
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
      getApplicationDetails: ({ id }: { id: number }) =>
        Promise.resolve({
          application: applications.getApplication(id)!,
          summary: null,
          detail: null,
          resumeFileName: null,
          reviewCard: null,
          receipt: null,
        } satisfies ApplicationDetails),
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
  fireEvent.click(
    await screen.findByRole("button", { name: /Engineer 2.*Employer 2/ }),
  );
  // The details are the Ready form's, with its own Send and Open.
  await waitFor(() => expect(pane().textContent).toContain("Engineer 2"));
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
    "Open the kept form in Nestor’s browser to complete the CAPTCHA, then press Check again.",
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
    name: "OpenAI · 1 (1)",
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

it("opens on the workbench with Answer once, Do on a page and Write or upload, and links Saved answers to Profile", async () => {
  useWorkbench();
  ask(0);
  ask(1);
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
  expect(card.textContent).toMatch(/Unlocks 2 · Employer [01], Employer [01]/u);
  expect(
    within(card)
      .getByRole("button", { name: "Profile & all sites" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  const onPage = screen.getByRole("region", { name: "Do on a page" });
  expect(within(onPage).getByText(/Blocking 1 queued job at Employer 2/u));
  expect(
    within(onPage).getByRole("button", { name: "Open page" }),
  ).toBeTruthy();
  expect(
    within(onPage).getByRole("button", { name: "Done — check now" }),
  ).toBeTruthy();
  const write = screen.getByRole("region", { name: "Write or upload" });
  expect(within(write).getByRole("textbox", { name: "Why this team?" }));
  expect(screen.getByRole("button", { name: "Saved answers" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^All items/u }));
  await screen.findByRole("list", { name: "Things needing you" });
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
  await screen.findByText(/2 applications continue/u);
  expect(applications.needsYou.findAnswer("notice-a")).toBe("One month");
  expect(applications.needsYou.findAnswer("notice-b")).toBe("One month");
  expect(applications.getApplication(claimed[0]!.id)?.state).toBe("queued");
  expect(applications.getApplication(claimed[1]!.id)?.state).toBe("queued");
  expect(startApplying).toHaveBeenCalled();
  await waitFor(() =>
    expect(document.activeElement).toBe(within(other).getByRole("textbox")),
  );
});

it("saves a Yes/No answer in one click and undoes it from the toast", async () => {
  useWorkbench();
  const task = ask(0, "travel", "Can you travel?", "boolean");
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
  const region = await screen.findByRole("region", { name: "Do on a page" });
  fireEvent.click(within(region).getByRole("button", { name: "Open page" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("open_need", { id: captcha.id }),
  );
  await within(region).findByText(/Opened in Nestor's browser/u);
  fireEvent.click(
    within(region).getByRole("button", { name: "Done — check now" }),
  );
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("check_need", { id: captcha.id }),
  );
  await within(region).findByText(/The site still needs the step/u);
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

it("keeps a global answer to saved answers when the person picks no Profile field, and Enter on the picker never saves", async () => {
  useWorkbench();
  request(0, {
    key: "github",
    prompt: "GitHub profile",
    profileTarget: "githubUrl",
  });
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: "GitHub profile" });
  const picker = within(card).getByRole("combobox");
  expect((picker as HTMLSelectElement).value).toBe("githubUrl");
  fireEvent.change(within(card).getByRole("textbox"), {
    target: { value: "https://github.com/someone" },
  });
  fireEvent.change(picker, { target: { value: "" } });
  fireEvent.keyDown(picker, { key: "Enter" });
  expect(applications.needsYou.findAnswer("github")).toBeFalsy();
  fireEvent.keyDown(within(card).getByRole("textbox"), { key: "Enter" });
  await screen.findByText(/^Saved\. /u);
  expect(applications.needsYou.findAnswer("github")).toBe(
    "https://github.com/someone",
  );
  expect(createProfileStore(jobs).read().githubUrl).toBeNull();
});

it("says nothing was skipped when every waiting application is running, and keeps the card", async () => {
  useWorkbench();
  ask(0, "travel", "Can you travel?", "boolean");
  jobs
    .sql("UPDATE applications SET state='running' WHERE id=?")
    .run(claimed[0]!.id);
  show("/job-finder/actions");
  const card = await screen.findByRole("article", { name: "Can you travel?" });
  fireEvent.click(within(card).getByRole("button", { name: "Skip" }));
  await screen.findByText(
    /Nothing skipped\. 1 application is left as they are/u,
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
  const region = await screen.findByRole("region", { name: "Do on a page" });
  expect(within(region).getByRole("button", { name: "Park" })).toBeTruthy();
  expect(within(region).queryByRole("button", { name: "Skip" })).toBeNull();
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
