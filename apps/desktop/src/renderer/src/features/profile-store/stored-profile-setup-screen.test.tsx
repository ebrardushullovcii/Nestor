// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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
  type ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import { ToastProvider } from "@renderer/components/ui/toast";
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
      if (command.type === "save_setup_state") {
        const nextSetupState = ProfileSetupStateSchema.parse(command.state);
        const resolvedCandidateIds = new Set(
          nextSetupState.reviewItems
            .filter((item) => item.status !== "pending")
            .map((item) => item.sourceCandidateId)
            .filter((id): id is string => typeof id === "string"),
        );
        state = {
          ...state,
          profileSetupState: nextSetupState,
          latestResumeImportReviewCandidates:
            state.latestResumeImportReviewCandidates.filter(
              (candidate) => !resolvedCandidateIds.has(candidate.id),
            ),
        };
      }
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
  render(
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>,
  );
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
    await screen.findByText(/AI needs setup/i),
  ).toBeTruthy();
  const statusEl = document.querySelector("[data-ai-connection-status]");
  expect(statusEl?.getAttribute("data-ai-connection-status")).toBe("missing_credentials");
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

test("in-place Work history edits persist cleanly across Basics, Work history, Job targets, repeat saves, and navigation without false conflicts", async () => {
  stubRouterRequest();
  const profileStore = createProfileStore(store);
  profileStore.patch({
    fields: {
      firstName: "Inês",
      lastName: "Moreira",
      fullName: "Inês Carvalho Moreira",
      headline: "Assistente administrativa",
      email: "ines.moreira@exemplo.test",
      phone: null,
      currentCity: "Porto",
      currentCountry: "Portugal",
      currentLocation: "Porto, Portugal",
    },
  });
  profileStore.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "experience_clinica_rececionista",
      companyName: "Clínica Dentária Sorriso Atlântico",
      title: "Rececionista",
      startDate: "2021",
      isCurrent: true,
      workMode: [],
      skills: [],
    }),
  });
  profileStore.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "experience_supermercado_operadora",
      companyName: "Supermercado Ribeirinho",
      title: "Operadora de caixa",
      isCurrent: false,
      workMode: [],
      skills: [],
    }),
  });
  createPreferencesStore(store).goals.patch({
    lists: { targetRoles: ["Assistente administrativa"] },
  });

  const candidateA: ResumeImportFieldCandidateSummary = {
    id: "cand_exp_supermercado_a",
    target: { section: "experience", key: "record", recordId: "experience_2" },
    label: "Experience",
    value: {
      companyName: "Supermercado Ribeirinho",
      title: "Operadora de caixa",
      isCurrent: false,
      workMode: [],
      achievements: [],
      skills: [],
      domainTags: [],
    },
    valuePreview:
      "Company: Supermercado Ribeirinho · Title: Operadora de caixa · Current role: No",
    confidence: 0.72,
    resolution: "needs_review",
    resolutionReason: "Work-history records stay review-first.",
    evidenceText: "Operadora de caixa - Supermercado Ribeirinho",
    notes: [],
    visualEvidence: [],
    conflictChoices: [],
  };
  const candidateB: ResumeImportFieldCandidateSummary = {
    id: "cand_exp_supermercado_b",
    target: {
      section: "experience",
      key: "record",
      recordId: "experience_supermercado_operadora",
    },
    label: "Experience - Supermercado Ribeirinho",
    value: {
      companyName: "Supermercado Ribeirinho",
      title: "Operadora de caixa",
      isCurrent: false,
      workMode: [],
      achievements: [],
      skills: [],
      domainTags: [],
    },
    valuePreview:
      "Company: Supermercado Ribeirinho · Title: Operadora de caixa · Current role: No",
    confidence: 0.72,
    resolution: "needs_review",
    resolutionReason: "Work-history records stay review-first.",
    evidenceText: "Operadora de caixa - Supermercado Ribeirinho",
    notes: [],
    visualEvidence: [],
    conflictChoices: [],
  };
  state = {
    ...state,
    profileSetupState: ProfileSetupStateSchema.parse({
      ...state.profileSetupState,
      currentStep: "essentials",
      reviewItems: [
        {
          id: "review_exp_a",
          step: "background",
          target: {
            domain: "experience",
            key: "record",
            recordId: "experience_2",
          },
          label: "Experience",
          reason: "Work-history records stay review-first.",
          severity: "recommended",
          status: "pending",
          proposedValue: candidateA.valuePreview,
          sourceCandidateId: candidateA.id,
          createdAt: "2026-12-13T19:38:44.904Z",
        },
        {
          id: "review_exp_b",
          step: "background",
          target: {
            domain: "experience",
            key: "record",
            recordId: null,
          },
          label: "Experience - Supermercado Ribeirinho",
          reason: "Work-history records stay review-first.",
          severity: "recommended",
          status: "pending",
          proposedValue: candidateB.valuePreview,
          sourceCandidateId: candidateB.id,
          createdAt: "2026-12-13T19:38:44.904Z",
        },
      ],
    }),
    latestResumeImportReviewCandidates: [candidateA, candidateB],
  };

  const router = renderSetup();

  // Step 1: correct Basics and save to Work history.
  const headline = await screen.findByLabelText(/^Headline/u);
  fireEvent.change(headline, {
    target: { value: "Rececionista e assistente administrativa" },
  });
  fireEvent.change(screen.getByLabelText(/^Phone$/u), {
    target: { value: "+351 912 345 678" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Work history" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("background"),
  );
  expect(profileStore.overview().fields.phone).toBe("+351 912 345 678");
  expect(screen.queryByText(/Profile updated in the background/u)).toBeNull();

  // Step 2: expand the second role card and make an in-place title + Skills used correction (overview JSON unchanged).
  fireEvent.click(await screen.findByText("Operadora de caixa"));
  const roleTitle = await screen.findByDisplayValue("Operadora de caixa");
  fireEvent.change(roleTitle, {
    target: { value: "Operadora de caixa (part-time)" },
  });
  const skillsInputs = screen.getAllByLabelText("Skills used");
  const supermercadoSkills = skillsInputs[1]!;
  fireEvent.change(supermercadoSkills, {
    target: { value: "Atendimento telefónico" },
  });
  fireEvent.keyDown(supermercadoSkills, { key: "Enter" });
  expect(screen.getByText("Atendimento telefónico")).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("targeting"),
  );
  expect(
    profileStore.records.get("experiences", "experience_supermercado_operadora")
      ?.record,
  ).toMatchObject({
    title: "Operadora de caixa (part-time)",
    skills: ["Atendimento telefónico"],
  });

  // Work history must now be clean on Job targets with no false background-merge toast.
  await waitFor(() =>
    expect(screen.getByText("No unsaved changes.")).toBeTruthy(),
  );
  expect(
    screen.queryByRole("button", { name: /Work history.*Unsaved changes/u }),
  ).toBeNull();
  expect(screen.queryByText(/Profile updated in the background/u)).toBeNull();

  // Step 3: add a target role and save cleanly without resending Work history.
  const commitsBeforeTargets = calls.filter(
    (call) => call.name === "commit_profile_edits",
  ).length;
  const targetRoleInput = await screen.findByLabelText("Target roles");
  fireEvent.change(targetRoleInput, { target: { value: "Rececionista" } });
  fireEvent.keyDown(targetRoleInput, { key: "Enter" });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Extras" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("extras"),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(createPreferencesStore(store).goals.read().targetRoles).toEqual([
    "Assistente administrativa",
    "Rececionista",
  ]);
  const targetCommits = calls
    .filter((call) => call.name === "commit_profile_edits")
    .slice(commitsBeforeTargets);
  expect(targetCommits).toHaveLength(1);
  expect(targetCommits[0]!.input).toMatchObject({
    upsert: [],
    remove: [],
    expectedRecords: [],
    goals: {
      lists: { targetRoles: ["Assistente administrativa", "Rececionista"] },
    },
  });

  // Step 4: go back to Work history, expand the same record, edit it a second time, and save cleanly.
  const setupSavesBeforeBack = workflow.filter(
    (command) => command.type === "save_setup_state",
  ).length;
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Setup steps" })).getByRole(
      "button",
      { name: /Work history/u },
    ),
  );
  await waitFor(() =>
    expect(
      within(screen.getByRole("navigation", { name: "Setup steps" }))
        .getByRole("button", { name: /Work history/u })
        .getAttribute("aria-current"),
    ).toBe("step"),
  );
  expect(
    workflow.filter((command) => command.type === "save_setup_state"),
  ).toHaveLength(setupSavesBeforeBack);
  fireEvent.click(await screen.findByText("Operadora de caixa (part-time)"));
  const editedTitle = await screen.findByDisplayValue(
    "Operadora de caixa (part-time)",
  );
  fireEvent.change(editedTitle, {
    target: { value: "Operadora de caixa sénior" },
  });
  const secondSkillsInput = screen.getAllByLabelText("Skills used")[1]!;
  fireEvent.change(secondSkillsInput, { target: { value: "Faturação" } });
  fireEvent.keyDown(secondSkillsInput, { key: "Enter" });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("targeting"),
  );
  await waitFor(() =>
    expect(screen.getByText("No unsaved changes.")).toBeTruthy(),
  );
  expect(
    profileStore.records.get("experiences", "experience_supermercado_operadora")
      ?.record,
  ).toMatchObject({
    title: "Operadora de caixa sénior",
    skills: ["Atendimento telefónico", "Faturação"],
  });
  expect(screen.queryByText(/Profile updated in the background/u)).toBeNull();

  // Step 5: navigating away after saving must not trigger the leave-confirmation dialog.
  await act(async () => {
    await router.navigate("/job-finder/settings");
  });
  expect(screen.queryByRole("dialog", { name: "Leave this page?" })).toBeNull();
  expect(await screen.findByText("Settings opened")).toBeTruthy();
});

test("pending edits across Work history and Job targets trigger the leave guard and Save and leave commits both", async () => {
  stubRouterRequest();
  const profileStore = createProfileStore(store);
  profileStore.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "work_pending",
      companyName: "Synthetic Employer",
      title: "Analyst",
      startDate: "2021-01",
      workMode: [],
      skills: [],
    }),
  });
  state = {
    ...state,
    profileSetupState: {
      ...state.profileSetupState,
      currentStep: "background",
    },
  };
  const router = renderSetup();

  // Make an unsaved Work history edit, then move to Job targets via the stepper.
  const roleTitle = await screen.findByDisplayValue("Analyst");
  fireEvent.change(roleTitle, { target: { value: "Lead Analyst" } });
  const setupSavesBeforeJump = workflow.filter(
    (command) => command.type === "save_setup_state",
  ).length;
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Setup steps" })).getByRole(
      "button",
      { name: /Job targets/u },
    ),
  );
  await waitFor(() =>
    expect(
      within(screen.getByRole("navigation", { name: "Setup steps" }))
        .getByRole("button", { name: /Job targets/u })
        .getAttribute("aria-current"),
    ).toBe("step"),
  );
  expect(
    workflow.filter((command) => command.type === "save_setup_state"),
  ).toHaveLength(setupSavesBeforeJump);

  // Add a pending target role while Work history is still unsaved.
  const targetRoleInput = await screen.findByLabelText("Target roles");
  fireEvent.change(targetRoleInput, { target: { value: "Analytics Lead" } });
  fireEvent.keyDown(targetRoleInput, { key: "Enter" });
  expect(
    screen.getByRole("button", { name: /Work history.*Unsaved changes/u }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /Job targets.*Unsaved changes/u }),
  ).toBeTruthy();

  // Leaving prompts the guard; Save and leave commits both pending edits atomically.
  await act(async () => {
    await router.navigate("/job-finder/settings");
  });
  expect(
    await screen.findByRole("dialog", { name: "Leave this page?" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save and leave" }));
  expect(await screen.findByText("Settings opened")).toBeTruthy();
  expect(
    profileStore.records.get("experiences", "work_pending")?.record,
  ).toMatchObject({ title: "Lead Analyst" });
  expect(createPreferencesStore(store).goals.read().targetRoles).toEqual([
    "Data Analyst",
    "Analytics Lead",
  ]);
});

test("a genuinely concurrent in-place edit to the same experience record is still refused instead of overwritten", async () => {
  const profileStore = createProfileStore(store);
  const initial = CandidateExperienceSchema.parse({
    id: "work_race",
    companyName: "Synthetic Employer",
    title: "Analyst A",
    startDate: "2020-01",
    workMode: [],
    skills: [],
  });
  profileStore.records.upsert({ collection: "experiences", record: initial });
  state = {
    ...state,
    profileSetupState: {
      ...state.profileSetupState,
      currentStep: "background",
    },
  };
  renderSetup();
  const roleTitle = await screen.findByDisplayValue("Analyst A");
  quiet = true;
  profileStore.records.upsert({
    collection: "experiences",
    record: { ...initial, title: "Concurrent Assistant Title" },
  });
  fireEvent.change(roleTitle, { target: { value: "User Typed Title" } });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "The saved experiences record changed while you were editing it.",
  );
  expect(
    profileStore.records.get("experiences", "work_race")?.record,
  ).toMatchObject({ title: "Concurrent Assistant Title" });
  expect(state.profileSetupState.currentStep).toBe("background");
});

test("a live in-place background update to another field of an edited record reloads and merges cleanly", async () => {
  const profileStore = createProfileStore(store);
  const initial = CandidateExperienceSchema.parse({
    id: "work_merge",
    companyName: "Synthetic Employer",
    title: "Analyst A",
    startDate: "2020-01",
    summary: "Old summary",
    workMode: [],
    skills: [],
  });
  profileStore.records.upsert({ collection: "experiences", record: initial });
  state = {
    ...state,
    profileSetupState: {
      ...state.profileSetupState,
      currentStep: "background",
    },
  };
  renderSetup();
  const roleTitle = await screen.findByDisplayValue("Analyst A");
  fireEvent.change(roleTitle, { target: { value: "User Edited Title" } });

  // Background updates summary in place (overview JSON does not change).
  act(() => {
    profileStore.records.upsert({
      collection: "experiences",
      record: { ...initial, summary: "Assistant updated summary" },
    });
  });
  await waitFor(() =>
    expect(screen.getByDisplayValue("Assistant updated summary")).toBeTruthy(),
  );
  expect(screen.getByDisplayValue("User Edited Title")).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("targeting"),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    profileStore.records.get("experiences", "work_merge")?.record,
  ).toMatchObject({
    title: "User Edited Title",
    summary: "Assistant updated summary",
  });
});

test("a case-only background record fix and a whitespace-only save stay clean without false conflicts", async () => {
  stubRouterRequest();
  const profileStore = createProfileStore(store);
  const initial = CandidateExperienceSchema.parse({
    id: "work_case",
    companyName: "Synthetic Employer",
    title: "analyst a",
    startDate: "2020-01",
    workMode: [],
    skills: [],
  });
  profileStore.records.upsert({ collection: "experiences", record: initial });
  state = {
    ...state,
    profileSetupState: {
      ...state.profileSetupState,
      currentStep: "background",
    },
  };
  const router = renderSetup();
  await screen.findByDisplayValue("analyst a");

  // Background fixes capitalization only; setup must adopt it so the next save uses the new expected record.
  act(() => {
    profileStore.records.upsert({
      collection: "experiences",
      record: { ...initial, title: "Analyst A" },
    });
  });
  const roleTitle = await screen.findByDisplayValue("Analyst A");

  // Whitespace-only edit saved without changing stored JSON still clears the dirty flag.
  fireEvent.change(roleTitle, { target: { value: "Analyst A   " } });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("targeting"),
  );
  await waitFor(() =>
    expect(screen.getByText("No unsaved changes.")).toBeTruthy(),
  );
  await act(async () => {
    await router.navigate("/job-finder/settings");
  });
  expect(screen.queryByRole("dialog", { name: "Leave this page?" })).toBeNull();
  expect(await screen.findByText("Settings opened")).toBeTruthy();
});

test("navigating from Work history to Import and refusing a malformed PDF leaves setup and edits intact, shows a visible alert, and allows clean replacement", async () => {
  const profileStore = createProfileStore(store);
  profileStore.setResumeSource({
    ...profileStore.read().baseResume,
    id: "resume_1",
    fileName: "synthetic.pdf",
    textContent: "Synthetic Candidate",
    extractionStatus: "ready",
  });
  profileStore.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "work_kept",
      companyName: "Synthetic Employer",
      title: "Verified Analyst",
      startDate: "2020-01",
      workMode: [],
      skills: [],
    }),
  });
  state = {
    ...state,
    profileSetupState: {
      ...state.profileSetupState,
      status: "in_progress",
      currentStep: "background",
    },
    latestResumeImportRun: ResumeImportRunSchema.parse({
      id: "run_prev",
      sourceResumeId: "resume_1",
      sourceResumeFileName: "synthetic.pdf",
      status: "review_ready",
      startedAt: "2026-10-26T00:00:00.000Z",
    }),
  };

  let attempt = 0;
  let midImportReads = 0;
  let importRunning = false;
  window.nestor.profileWorkflow.run = (command) => {
    workflow.push(command);
    if (command.type === "read" && importRunning) midImportReads++;
    return Promise.resolve({ state, message: null });
  };
  window.nestor.profileWorkflow.importResume = async () => {
    attempt++;
    if (attempt === 1) {
      // Malformed p19-cv-export-error.pdf refused before creating a run.
      throw new Error(
        "Error invoking remote method 'profile-workflow:import-resume': ResumeImportUnreadableFileError: p19-cv-export-error.pdf could not be opened as a PDF; it looks damaged or incomplete. Your current resume is unchanged. Save or export it again, or import a DOCX or text copy.",
      );
    }
    importRunning = true;
    // Simulate parser emitting profile_activity while parsing before finalization.
    store.notify({
      cause: "profile_activity",
      stages: [],
      ids: null,
      searchId: null,
    });
    await Promise.resolve();
    importRunning = false;
    state = {
      ...state,
      profileSetupState: {
        ...state.profileSetupState,
        currentStep: "essentials",
      },
      latestResumeImportRun: ResumeImportRunSchema.parse({
        id: "run_new",
        sourceResumeId: "resume_2",
        sourceResumeFileName: "replacement.pdf",
        status: "review_ready",
        startedAt: "2026-10-26T01:00:00.000Z",
      }),
    };
    return { state, message: "Resume imported." };
  };

  renderSetup();
  await screen.findByDisplayValue("Verified Analyst");

  // Jump from Work history to Import via stepper: must NOT write save_setup_state.
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Setup steps" })).getByRole(
      "button",
      { name: /Import/u },
    ),
  );
  const replaceButton = await screen.findByRole("button", {
    name: "Replace resume",
  });
  expect(
    workflow.filter((command) => command.type === "save_setup_state"),
  ).toHaveLength(0);
  expect(state.profileSetupState.currentStep).toBe("background");

  // Upload malformed file: refused visibly, no DB writes, previous import preserved.
  fireEvent.click(replaceButton);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("damaged, incomplete, or empty");
  // Rejection and retention are said once: the kept file is named instead
  // of the generic "Your current resume is unchanged." sentence.
  expect(alert.textContent).toContain(
    "Your current resume, synthetic.pdf, is still in use.",
  );
  expect(alert.textContent).not.toContain("unchanged");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(
    workflow.filter((command) => command.type === "save_setup_state"),
  ).toHaveLength(0);
  expect(
    calls.filter((call) => call.name === "commit_profile_edits"),
  ).toHaveLength(0);
  expect(state.profileSetupState.currentStep).toBe("background");
  expect(
    profileStore.records.get("experiences", "work_kept")?.record,
  ).toMatchObject({ title: "Verified Analyst" });

  // Returning to Work history still shows the refusal alert until dismissed or retried.
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Setup steps" })).getByRole(
      "button",
      { name: /Work history/u },
    ),
  );
  await screen.findByDisplayValue("Verified Analyst");
  expect(screen.getByRole("alert").textContent).toContain(
    "Your current resume, synthetic.pdf, is still in use.",
  );

  // Trigger a valid replacement: no mid-import read, alert clears, setup advances.
  fireEvent.click(screen.getByRole("button", { name: "Choose another file" }));
  await waitFor(() =>
    expect(
      within(screen.getByRole("navigation", { name: "Setup steps" }))
        .getByRole("button", { name: /Basics/u })
        .getAttribute("aria-current"),
    ).toBe("step"),
  );
  expect(midImportReads).toBe(0);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a replacement suggestion naming a removed role stays a suggestion in Work history until the person edits or confirms it", async () => {
  // Synthetic replica of profile-v31 47/62: the person removed the bartender
  // role; the saved profile keeps the other role only, and the replacement
  // document suggests the bartender under the stale id experience_1.
  const profileStore = createProfileStore(store);
  profileStore.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "experience_senior",
      companyName: "Synthetic Logistics",
      title: "Senior Data Engineer",
      startDate: "2022-09",
      isCurrent: true,
      workMode: [],
      skills: [],
    }),
  });
  const bartender: ResumeImportFieldCandidateSummary = {
    id: "cand_bartender",
    target: { section: "experience", key: "record", recordId: "experience_1" },
    label: "Bartender, Synthetic Tavern",
    value: {
      companyName: "Synthetic Tavern",
      title: "Bartender",
      startDate: "2014",
      endDate: "2016",
      isCurrent: false,
      workMode: [],
      achievements: [],
      skills: [],
      domainTags: [],
    },
    valuePreview:
      "Company: Synthetic Tavern · Title: Bartender · Start: 2014 · End: 2016",
    confidence: 0.8,
    resolution: "needs_review",
    resolutionReason: "Work-history records stay review-first.",
    evidenceText: "Bartender, Synthetic Tavern 2014-2016",
    notes: [],
    visualEvidence: [],
    conflictChoices: [],
  };
  state = {
    ...state,
    profileSetupState: ProfileSetupStateSchema.parse({
      ...state.profileSetupState,
      currentStep: "background",
      reviewItems: [
        {
          id: "review_bartender",
          step: "background",
          target: {
            domain: "experience",
            key: "record",
            recordId: "experience_1",
          },
          label: "Bartender, Synthetic Tavern",
          reason:
            "Check the employer, title and dates before adding this role to your work history.",
          severity: "recommended",
          status: "pending",
          proposedValue: bartender.valuePreview,
          sourceCandidateId: bartender.id,
          createdAt: "2026-12-13T19:38:44.904Z",
        },
      ],
    }),
    latestResumeImportReviewCandidates: [bartender],
  };

  renderSetup();
  await screen.findByDisplayValue("Senior Data Engineer");

  // Work history lists the saved role only; the suggestion is not a role.
  expect(document.getElementById("experience-record-experience_1")).toBeNull();
  expect(screen.queryByDisplayValue("Synthetic Tavern")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit this/u })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Clear current value" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Dismiss for now" })).toBeTruthy();

  // An unrelated edit saves the saved role only and leaves the suggestion
  // pending.
  fireEvent.change(screen.getByDisplayValue("Senior Data Engineer"), {
    target: { value: "Senior Data Engineer (Logistics)" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  await waitFor(() =>
    expect(state.profileSetupState.currentStep).toBe("targeting"),
  );
  expect(
    profileStore.records.get("experiences", "experience_senior")?.record,
  ).toMatchObject({ title: "Senior Data Engineer (Logistics)" });
  expect(profileStore.records.get("experiences", "experience_1")).toBeFalsy();
  expect(
    state.profileSetupState.reviewItems.find(
      (item) => item.id === "review_bartender",
    )?.status,
  ).toBe("pending");

  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Setup steps" })).getByRole(
      "button",
      { name: /Work history/u },
    ),
  );
  await screen.findByDisplayValue("Senior Data Engineer (Logistics)");
  expect(document.getElementById("experience-record-experience_1")).toBeNull();

  // Asking to edit it opens it, labelled as not saved yet.
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Edit before adding Bartender, Synthetic Tavern",
    }),
  );
  const card = await waitFor(() => {
    const element = document.getElementById("experience-record-experience_1");
    expect(element).not.toBeNull();
    return element!;
  });
  expect(card.textContent).toContain("Suggestion · not saved yet");
  expect(within(card).getByDisplayValue("Synthetic Tavern")).toBeTruthy();
});

test("same-field background edit in Guided setup surfaces a conflict and refuses stale overwrite on Save", async () => {
  renderSetup();
  const headline = await screen.findByLabelText(/^Headline/u);
  fireEvent.change(headline, { target: { value: "My setup edit" } });

  // Live background edit changes the same dirty field.
  act(() => {
    createProfileStore(store).patch({
      fields: { headline: "Saved from elsewhere" },
    });
  });

  expect(
    await screen.findByRole("button", { name: "Discard my edits and reload" }),
  ).toBeTruthy();

  // Saving without discarding sends the pre-conflict expected value so backend refuses honestly.
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Work history" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "changed while you were editing",
  );
  expect(createProfileStore(store).overview().fields.headline).toBe(
    "Saved from elsewhere",
  );
});
