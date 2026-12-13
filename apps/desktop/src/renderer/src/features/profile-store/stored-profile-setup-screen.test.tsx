// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import {
  CandidateExperienceSchema,
  ProfileSetupStateSchema,
  ResumeImportRunSchema,
  type AiProviderControlState,
  type DesktopAiBridge,
  type DesktopJobsBridge,
  type DesktopProfileWorkflowBridge,
  type ProfileWorkflowCommand,
  type ProfileWorkflowState,
} from "@nestor/contracts";
import {
  createPreferencesStore,
  createProfileStore,
  createJobSitesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createJobCommandRunner } from "@nestor/job-finder/job-commands";
import { FindJobsScreen } from "@renderer/features/find-jobs/find-jobs-screen";
import { takeFirstSearchRequest } from "@renderer/features/find-jobs/first-search";
import { StoredProfileSetupScreen } from "./stored-profile-setup-screen";

let store: JobStore;
let calls: { name: string; input: unknown }[];
let workflow: ProfileWorkflowCommand[];
let state: ProfileWorkflowState;
// While set, the screen hears of no store change (an edit it never saw).
let quiet = false;

beforeEach(() => {
  store = openJobStore(":memory:");
  calls = [];
  workflow = [];
  quiet = false;
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const run = createJobCommandRunner({ store });
  const jobs: DesktopJobsBridge = {
    run: (name, input) => {
      calls.push({ name, input });
      return run(name, input);
    },
    onChange: (listener) =>
      store.onChange((change) => {
        if (!quiet) listener(change);
      }),
    onSearchStatus: () => () => {},
  };
  state = {
    profileSetupState: {
      status: "in_progress",
      currentStep: "essentials",
      completedAt: null,
      lastResumedAt: null,
      reviewItems: [],
    },
    latestResumeImportRun: null,
    latestResumeImportReviewCandidates: [],
    resumeImportActive: false,
  };
  const profileWorkflow: DesktopProfileWorkflowBridge = {
    run: (command) => {
      workflow.push(command);
      if (command.type === "save_setup_state")
        state = {
          ...state,
          profileSetupState: ProfileSetupStateSchema.parse(command.state),
        };
      return Promise.resolve({ state, message: null });
    },
    importResume: () => new Promise(() => {}),
    cancelImportResume: () => {},
    cancelSiteCheck: () => {},
    checkSite: () => new Promise(() => {}),
  };
  Object.assign(window, { nestor: { jobs, profileWorkflow } });
  createProfileStore(store).patch({
    fields: {
      firstName: "Synthetic",
      lastName: "Candidate",
      fullName: "Synthetic Candidate",
      email: "synthetic@example.test",
      headline: "Analyst",
      currentLocation: "Berlin",
    },
  });
  createPreferencesStore(store).goals.patch({
    lists: { targetRoles: ["Data Analyst"] },
  });
});
afterEach(() => {
  cleanup();
  takeFirstSearchRequest();
  store.close();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

function renderSetup() {
  const router = createMemoryRouter(
    [
      {
        path: "/job-finder/profile/setup",
        element: <StoredProfileSetupScreen />,
      },
      { path: "/job-finder/discovery", element: <FindJobsScreen /> },
      { path: "/job-finder/settings", element: <p>Settings opened</p> },
      { path: "*", element: <p>Elsewhere</p> },
    ],
    { initialEntries: ["/job-finder/profile/setup"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

function stubRouterRequest() {
  // React Router constructs a Node Request with a jsdom AbortSignal.
  const NativeRequest = globalThis.Request;
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const options = { ...init };
        delete options.signal;
        super(input, options);
      }
    },
  );
}

test("finishing saves setup before Find jobs attempts its first search and allows retry there", async () => {
  stubRouterRequest();
  createProfileStore(store).patch({
    fields: { "workEligibility.requiresVisaSponsorship": false },
    lists: { "workEligibility.authorizedWorkCountries": ["Germany"] },
  });
  createJobSitesStore(store).add({
    text: "https://synthetic.example.test/jobs",
  });
  const router = renderSetup();
  const jobs = window.nestor.jobs;
  const run = jobs.run.bind(jobs);
  let attempts = 0;
  vi.spyOn(jobs, "run").mockImplementation((name, input) => {
    if (name !== "start_search") return run(name, input);
    attempts++;
    expect(state.profileSetupState.status).toBe("completed");
    expect(router.state.location.pathname).toBe("/job-finder/discovery");
    return attempts === 1
      ? Promise.reject(new Error("Search service is temporarily unavailable."))
      : run("search_status", {});
  });
  const headline = await screen.findByLabelText(/^Headline/u);
  fireEvent.change(headline, { target: { value: "Senior Analyst" } });
  fireEvent.click(
    screen.getByRole("button", { name: "Finish setup and find jobs" }),
  );

  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/job-finder/discovery"),
  );
  expect(
    await screen.findByRole("heading", { name: "Find jobs" }),
  ).toBeTruthy();
  expect(
    await screen.findByText("Search service is temporarily unavailable."),
  ).toBeTruthy();
  expect(createProfileStore(store).overview().fields.headline).toBe(
    "Senior Analyst",
  );
  fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
  await waitFor(() => expect(attempts).toBe(2));
  expect(
    screen.queryByText("Search service is temporarily unavailable."),
  ).toBeNull();
  expect(state.profileSetupState.status).toBe("completed");
});

test("a setup step saves only what changed, then the step reached", async () => {
  renderSetup();
  const headline = await screen.findByLabelText(/^Headline/u);
  fireEvent.change(headline, { target: { value: "Senior Analyst" } });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Work history" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("background"),
  );
  expect(createProfileStore(store).overview().fields.headline).toBe(
    "Senior Analyst",
  );
  // The readiness panel reads a page of sites independently of step saves.
  expect(calls).not.toContainEqual({ name: "list_sites", input: { limit: 1 } });
  const commits = calls.filter((call) => call.name === "commit_profile_edits");
  expect(commits).toHaveLength(1);
  expect(commits[0]!.input).toMatchObject({
    profile: {
      fields: { headline: "Senior Analyst" },
      expected: { headline: "Analyst" },
    },
  });
  // Nothing outside the edited field crossed the bridge.
  expect(
    Object.keys(
      (commits[0]!.input as { profile: { fields: object } }).profile.fields,
    ),
  ).toEqual(["headline"]);
  expect(workflow.map((command) => command.type)).toContain("save_setup_state");
});

test("a profile change setup never saw is not overwritten", async () => {
  renderSetup();
  const headline = await screen.findByLabelText(/^Headline/u);
  quiet = true;
  createProfileStore(store).patch({
    fields: { headline: "Changed elsewhere" },
  });
  fireEvent.change(headline, { target: { value: "Typed in setup" } });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Work history" }),
  );
  await waitFor(() =>
    expect(calls.some((call) => call.name === "commit_profile_edits")).toBe(
      true,
    ),
  );
  // The edit was checked against the value setup read; the newer one stays,
  // and setup does not move on as if it had saved.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(createProfileStore(store).overview().fields.headline).toBe(
    "Changed elsewhere",
  );
  expect(state.profileSetupState.currentStep).toBe("essentials");
});

test("a held-back background change is not overwritten: no deleted record comes back, no delivered value is lost", async () => {
  const profile = createProfileStore(store);
  const record = (id: string, title: string) =>
    CandidateExperienceSchema.parse({
      id,
      title,
      companyName: "Synthetic Employer",
      startDate: "2020-01",
      workMode: [],
    });
  profile.records.upsert({
    collection: "experiences",
    record: record("work_a", "Analyst A"),
  });
  state = {
    ...state,
    profileSetupState: {
      ...state.profileSetupState,
      currentStep: "background",
    },
  };
  renderSetup();
  const title = await screen.findByDisplayValue("Analyst A");
  fireEvent.change(title, { target: { value: "Edited A" } });
  // Elsewhere, A is deleted, B added and the headline changed; setup hears
  // of it, reads the store again, and holds the conflicting change back from
  // its draft.
  const reads = () =>
    calls.filter((call) => call.name === "list_profile_records").length;
  const readsBefore = reads();
  act(() => {
    profile.patch({ fields: { headline: "Delivered by the Assistant" } });
    profile.records.remove("experiences", "work_a");
    profile.records.upsert({
      collection: "experiences",
      record: record("work_b", "Analyst B"),
    });
    store.notify({ cause: "profile", stages: [], ids: null, searchId: null });
  });
  await waitFor(() => expect(reads()).toBeGreaterThan(readsBefore));
  await new Promise((resolve) => setTimeout(resolve, 300));
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  await waitFor(() =>
    expect(calls.some((call) => call.name === "commit_profile_edits")).toBe(
      true,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(
    profile.records
      .list({ collection: "experiences", text: "", after: 0, limit: 10 })
      .rows.map((row) => row.record.id),
  ).toEqual(["work_b"]);
  expect(profile.overview().fields.headline).toBe("Delivered by the Assistant");
  // The refusal shows on the step, not only on the import screen.
  expect(screen.getByRole("alert").textContent).not.toBe("");
  expect(state.profileSetupState.currentStep).toBe("background");
});

test("setup remains editable while deferred vision is active and saves only the changed field", async () => {
  state.resumeImportActive = true;
  state.latestResumeImportRun = ResumeImportRunSchema.parse({
    id: "deferred",
    sourceResumeId: "synthetic",
    sourceResumeFileName: "long.pdf",
    trigger: "import",
    status: "applied",
    startedAt: "2026-10-29T00:00:00Z",
    modelRoles: { vision: { status: "running" } },
  });
  renderSetup();
  const website = await screen.findByLabelText("Website");
  fireEvent.change(website, {
    target: { value: "https://synthetic.example.test/" },
  });
  const save = screen.getByRole("button", {
    name: "Save and continue to Work history",
  });
  expect(save.hasAttribute("disabled")).toBe(false);
  fireEvent.click(save);
  await waitFor(() =>
    expect(createProfileStore(store).overview().fields.portfolioUrl).toBe(
      "https://synthetic.example.test/",
    ),
  );
});

test("a failed site check when finishing setup shows an inline error and can be retried", async () => {
  stubRouterRequest();
  const jobs = window.nestor.jobs;
  const run = jobs.run.bind(jobs);
  await run("add_sites", { text: "https://jobs.example.test" });
  createProfileStore(store).patch({
    fields: { "workEligibility.requiresVisaSponsorship": false },
    lists: { "workEligibility.authorizedWorkCountries": ["Germany"] },
  });
  state.profileSetupState.currentStep = "extras";
  let refused = false;
  jobs.run = (name, input) => {
    if (name === "list_sites" && Object.keys(input).length === 1 && !refused) {
      refused = true;
      return Promise.reject(
        new Error(
          "Error invoking remote method 'jobs:run': Error: Unexpected site read",
        ),
      );
    }
    return run(name, input);
  };
  const router = renderSetup();
  const finish = await screen.findByRole("button", {
    name: "Finish setup and find jobs",
  });
  await waitFor(() => {
    expect(finish.hasAttribute("disabled")).toBe(false);
    expect(finish.getAttribute("aria-disabled")).toBeNull();
    expect(finish.isConnected).toBe(true);
  });
  fireEvent.click(finish);
  await waitFor(() => expect(refused).toBe(true));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not check your job sites. Try finishing setup again.",
  );
  expect(state.profileSetupState.status).toBe("in_progress");
  expect(state.profileSetupState.currentStep).toBe("extras");

  fireEvent.click(finish);
  await waitFor(() => expect(state.profileSetupState.status).toBe("completed"));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/job-finder/discovery"),
  );
});

test("cold setup distinguishes an unreadable site list from zero enabled sites", async () => {
  createProfileStore(store).patch({
    fields: { "workEligibility.requiresVisaSponsorship": false },
    lists: { "workEligibility.authorizedWorkCountries": ["Germany"] },
  });
  state.profileSetupState.currentStep = "extras";
  const jobs = window.nestor.jobs;
  const run = jobs.run.bind(jobs);
  let refuse = true;
  vi.spyOn(jobs, "run").mockImplementation((name, input) => {
    if (name === "list_sites" && refuse)
      return Promise.reject(new Error("Unexpected site read"));
    return run(name, input);
  });
  renderSetup();

  const finish = await screen.findByRole("button", {
    name: "Finish setup and find jobs",
  });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn’t read your job sites",
  );
  expect(finish.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText(/add a job site/i)).toBeNull();

  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/add a job site/i)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(finish.hasAttribute("disabled")).toBe(true);

  act(() => {
    createJobSitesStore(store).add({ text: "https://jobs.example.test" });
  });
  await waitFor(() => expect(finish.hasAttribute("disabled")).toBe(false));
});

test("a failed first read shows the framed read error under the page header, then recovers", async () => {
  const jobs = (window as unknown as { nestor: { jobs: DesktopJobsBridge } })
    .nestor.jobs;
  const { run } = jobs as { run: DesktopJobsBridge["run"] };
  let refuse = true;
  jobs.run = ((name, input) =>
    refuse && name === "get_profile"
      ? Promise.reject(
          new Error(
            "Error invoking remote method 'jobs:run': Error: The job store could not be read",
          ),
        )
      : run(name, input)) as DesktopJobsBridge["run"];
  renderSetup();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn’t read your profile");
  expect(alert.textContent).toContain("The job store could not be read.");
  expect(alert.textContent).not.toContain("Error invoking remote method");
  expect(screen.getByRole("heading", { name: "Guided setup" })).toBeTruthy();
  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText(/^Headline/u)).toBeTruthy();
});

test("fresh profile setup shows AI connection state and routes to Settings > AI without gating setup or probing the network", async () => {
  stubRouterRequest();
  state = {
    ...state,
    profileSetupState: {
      status: "not_started",
      currentStep: "import",
      completedAt: null,
      lastResumedAt: null,
      reviewItems: [],
    },
  };
  const controlState: AiProviderControlState = {
    settings: {
      configuredInApp: false,
      providerId: "opencode_go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "responses",
      model: "muse-ember-1.1-free",
      reasoningEffort: "high",
      stageOverrides: {},
      updatedAt: null,
    },
    effective: {
      providerId: "opencode_go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "responses",
      model: "muse-ember-1.1-free",
      reasoningEffort: "high",
      source: "default",
      hasApiKey: false,
      keySource: "none",
      maskedKey: null,
    },
    encryptionAvailable: true,
    keys: [],
    envSummary: {
      hasApiKey: false,
      baseUrl: null,
      model: null,
      apiMode: null,
      reasoningEffort: null,
    },
  };
  const updateSettings = vi.fn();
  const testConnection = vi.fn();
  const ai: DesktopAiBridge = {
    getState: vi.fn(() => Promise.resolve(controlState)),
    updateSettings,
    saveApiKey: vi.fn(),
    clearApiKey: vi.fn(),
    testConnection,
    getUsageSummary: vi.fn(),
    getSearchUsage: vi.fn(),
    getSiteYieldMetrics: vi.fn(),
  };
  Object.assign(window.nestor, { ai });

  const router = renderSetup();
  expect(
    await screen.findByText(/OpenCode Go \(muse-ember-1\.1-free\) — free bundled provider, no API key needed/i),
  ).toBeTruthy();
  const statusEl = document.querySelector("[data-ai-connection-status]");
  expect(statusEl?.getAttribute("data-ai-connection-status")).toBe("bundled_free");
  expect(statusEl?.getAttribute("data-ai-connection-surface")).toBe("setup");
  // Setup entry paths remain completely ungated.
  expect(
    screen.getByRole("button", { name: /Choose my resume file/i }).hasAttribute("disabled"),
  ).toBe(false);
  expect(
    screen.getByRole("button", { name: /Enter details manually/i }).hasAttribute("disabled"),
  ).toBe(false);
  expect(testConnection).not.toHaveBeenCalled();
  expect(updateSettings).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Settings > AI" }));
  await waitFor(() => {
    expect(router.state.location.pathname).toBe("/job-finder/settings");
    expect(router.state.location.hash).toBe("#settings-ai-behavior");
  });
});

test("fresh profile setup warns about missing personal provider credentials without disabling setup paths", async () => {
  state = {
    ...state,
    profileSetupState: {
      status: "not_started",
      currentStep: "import",
      completedAt: null,
      lastResumedAt: null,
      reviewItems: [],
    },
  };
  const controlState: AiProviderControlState = {
    settings: {
      configuredInApp: true,
      providerId: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiMode: "responses",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      stageOverrides: {},
      updatedAt: "2026-12-12T10:00:00.000Z",
    },
    effective: {
      providerId: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiMode: "responses",
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      source: "in_app",
      hasApiKey: false,
      keySource: "none",
      maskedKey: null,
    },
    encryptionAvailable: true,
    keys: [],
    envSummary: {
      hasApiKey: false,
      baseUrl: null,
      model: null,
      apiMode: null,
      reasoningEffort: null,
    },
  };
  const testConnection = vi.fn();
  const ai: DesktopAiBridge = {
    getState: vi.fn(() => Promise.resolve(controlState)),
    updateSettings: vi.fn(),
    saveApiKey: vi.fn(),
    clearApiKey: vi.fn(),
    testConnection,
    getUsageSummary: vi.fn(),
    getSearchUsage: vi.fn(),
    getSiteYieldMetrics: vi.fn(),
  };
  Object.assign(window.nestor, { ai });

  renderSetup();
  expect(
    await screen.findByText(/AI needs an API key: OpenAI \(gpt-6\.2-sol\)/i),
  ).toBeTruthy();
  const statusEl = document.querySelector("[data-ai-connection-status]");
  expect(statusEl?.getAttribute("data-ai-connection-status")).toBe(
    "missing_credentials",
  );
  expect(statusEl?.getAttribute("data-ai-connection-tone")).toBe("warning");
  expect(
    screen.getByRole("button", { name: /Choose my resume file/i }).hasAttribute("disabled"),
  ).toBe(false);
  expect(testConnection).not.toHaveBeenCalled();
});
