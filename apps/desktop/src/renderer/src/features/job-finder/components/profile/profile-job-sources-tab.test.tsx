// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createJobSitesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createJobCommandRunner } from "@nestor/job-finder/job-commands";
import {
  SourceInstructionArtifactSchema,
  type JobCommandName,
} from "@nestor/contracts";
import { MemoryRouter } from "react-router-dom";
import {
  AssistantProvider,
  useAssistant,
} from "../../assistant/assistant-provider";
import {
  buildFindJobSitesStarterPrompt,
  ProfileJobSourcesTab,
  readSelectedSites,
} from "./profile-job-sources-tab";

vi.mock("@renderer/components/ui/toast", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
let store: JobStore;
let requests: { name: JobCommandName; input: unknown }[];
beforeEach(() => {
  store = openJobStore(":memory:");
  requests = [];
  const run = createJobCommandRunner({ store });
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      jobs: {
        run: (name: JobCommandName, input: unknown) => {
          requests.push({ name, input });
          return run(name, input);
        },
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
      },
    },
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  store.close();
});
const props = {
  isSourceDebugPending: () => false,
  isSourceInstructionPending: () => false,
  isSourceInstructionVerifyPending: () => false,
  onGetSourceDebugRunDetails: () => Promise.reject(new Error("Not used")),
  onRunSourceDebug: vi.fn(),
  onSaveSourceInstructionArtifact: vi.fn(),
  onVerifySourceInstructions: vi.fn(),
  recentSourceDebugRuns: [],
  sourceInstructionArtifacts: [],
};

test("bulk add writes sites directly and explains duplicates", async () => {
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://first.example.test/jobs" });
  render(<ProfileJobSourcesTab {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Add sites" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Job site URLs" }), {
    target: {
      value:
        "https://first.example.test/jobs\nhttps://second.example.test/jobs",
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add and turn on" }));
  await screen.findByText(
    "Added and turned on 1 site. 1 was already in your list.",
  );
  expect(sites.counts().all).toBe(2);
  expect(requests.some((request) => request.name === "add_sites")).toBe(true);
});

test("900 sites stay paged; finding, editing and switching one never loads or saves a profile", async () => {
  const sites = createJobSitesStore(store);
  sites.add({
    text: Array.from(
      { length: 900 },
      (_, index) =>
        `https://board-${String(index).padStart(3, "0")}.example.test/jobs`,
    ).join("\n"),
  });
  const { container } = render(<ProfileJobSourcesTab {...props} />);
  await waitFor(() =>
    expect(container.querySelectorAll("[data-list-row-id]").length).toBe(25),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Find a site" }), {
    target: { value: "board-899" },
  });
  await waitFor(() =>
    expect(container.querySelectorAll("[data-list-row-id]").length).toBe(1),
  );
  const name = await screen.findByRole("textbox", { name: "Site name" });
  fireEvent.change(name, { target: { value: "My last board" } });
  fireEvent.blur(name);
  await waitFor(() => expect(sites.get(900)?.label).toBe("My last board"));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Include this site in searches" }),
  );
  await waitFor(() => expect(sites.get(900)?.enabled).toBe(false));
  expect(sites.get(899)?.enabled).toBe(true);
  expect(sites.counts().all).toBe(900);
  expect(
    requests
      .filter((request) => request.name === "list_sites")
      .every((request) => (request.input as { limit: number }).limit === 25),
  ).toBe(true);
});

test("another page or search replaces the rows without leaving the last ones folding away as blank strips", async () => {
  // With motion on, rows that leave a list fold away in place. Another page
  // of sites is another list: none of its predecessors may linger.
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  try {
    const sites = createJobSitesStore(store);
    sites.add({
      text: Array.from(
        { length: 134 },
        (_, index) =>
          `https://board-${String(index).padStart(3, "0")}.example.test/jobs`,
      ).join("\n"),
    });
    const { container } = render(<ProfileJobSourcesTab {...props} />);
    const shown = () =>
      [...container.querySelectorAll("[data-list-row-id]")].map((row) => ({
        id: row.getAttribute("data-list-row-id"),
        exiting: row.hasAttribute("data-exiting"),
      }));
    await waitFor(() => expect(shown()).toHaveLength(25));
    const firstPage = shown().map((row) => row.id);
    for (const step of [
      () => fireEvent.click(screen.getByRole("button", { name: "Next sites" })),
      () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Previous sites" }),
        ),
      () =>
        fireEvent.change(screen.getByRole("textbox", { name: "Find a site" }), {
          target: { value: "board-1" },
        }),
    ]) {
      const before = shown().map((row) => row.id).join();
      step();
      await waitFor(() =>
        expect(shown().map((row) => row.id).join()).not.toBe(before),
      );
      expect(shown().filter((row) => row.exiting)).toEqual([]);
    }
    expect(firstPage).toHaveLength(25);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("verified sites show a Site Check badge in both the list row and detail header with non-overlapping full-width form layout", async () => {
  const sites = createJobSitesStore(store);
  sites.add({
    text: "https://landing.jobs/jobs\nhttps://unchecked.example.test/jobs",
  });
  const rows = sites.list({ text: "", filter: "all", limit: 25 }).rows;
  const verifiedSite = rows.find((row) => row.url.includes("landing.jobs"))!;
  const uncheckedSite = rows.find((row) =>
    row.url.includes("unchecked.example.test"),
  )!;
  sites.record(verifiedSite.id, {
    health: "healthy",
    instructionStatus: "validated",
    validatedInstructionId: "inst-verified-1",
    lastVerifiedAt: "2026-12-01T14:00:00.000Z",
  });
  sites.record(uncheckedSite.id, {
    health: "healthy",
    instructionStatus: "missing",
  });

  const { container } = render(
    <ProfileJobSourcesTab
      {...props}
      sourceInstructionArtifacts={[
        SourceInstructionArtifactSchema.parse({
          id: "inst-verified-1",
          targetId: String(verifiedSite.id),
          status: "validated",
          createdAt: "2026-12-01T14:00:00.000Z",
          updatedAt: "2026-12-01T14:00:00.000Z",
          acceptedAt: "2026-12-01T14:00:00.000Z",
          basedOnRunId: "run-1",
          navigationGuidance: ["Use the jobs list page directly."],
          searchGuidance: [],
          detailGuidance: [],
          applyGuidance: [],
          warnings: [],
          versionInfo: {
            promptProfileVersion: "1",
            toolsetVersion: "1",
            adapterVersion: "1",
          },
          verification: {
            id: "ver-1",
            replayRunId: "run-1",
            verifiedAt: "2026-12-01T14:00:00.000Z",
            outcome: "passed",
            proofSummary: "Verified live job extraction.",
            versionInfo: {
              promptProfileVersion: "1",
              toolsetVersion: "1",
              adapterVersion: "1",
            },
          },
        }),
      ]}
    />,
  );

  const nameInput = await screen.findByRole("textbox", { name: "Site name" });
  const detail = screen.getByRole("region", { name: "Site details" });
  const listRow = container.querySelector(
    `[data-list-row-id="${verifiedSite.id}"]`,
  );
  const uncheckedRow = container.querySelector(
    `[data-list-row-id="${uncheckedSite.id}"]`,
  );

  expect(listRow?.textContent).toContain("Healthy");
  expect(listRow?.textContent).toMatch(/Verified\s*·/u);
  expect(uncheckedRow?.textContent).toContain("Healthy");
  expect(uncheckedRow?.textContent).not.toContain("Verified");

  const detailHeader = detail.querySelector("header");
  expect(detailHeader?.textContent).toMatch(/Guidance ready\s*·\s*Verified/u);

  const detailBody = detailHeader?.nextElementSibling as HTMLElement | null;
  expect(detailBody?.className).toContain("grid-cols-[minmax(0,1fr)]");
  expect(detailBody?.className).toContain("min-w-0");
  expect(detailBody?.className).toContain("@container/site-detail");

  const urlInput = screen.getByRole("textbox", { name: "Starting page URL" });
  const notesInput = screen.getByRole("textbox", { name: "Site notes" });
  expect(nameInput.className).toContain("w-full");
  expect(urlInput.className).toContain("w-full");
  expect(notesInput.className).toContain("w-full");

  // No viewport lg:grid-cols-2 / manual row-span-2 / md:col-span-2 grid overlap classes.
  expect(detail.innerHTML).not.toContain("lg:grid-cols-2");
  expect(detail.innerHTML).not.toContain("lg:row-span-2");
  expect(detail.innerHTML).not.toContain("lg:col-start-");
  expect(detail.innerHTML).not.toContain("md:col-span-2");
});

test("Find sites with Assistant CTA opens assistant with a tailored prefilled prompt without auto-sending", () => {
  function AssistantStateProbe() {
    const assistant = useAssistant();
    return (
      <output data-testid="assistant-probe">
        {JSON.stringify({
          open: assistant?.open ?? false,
          prefill: assistant?.prefill ?? null,
        })}
      </output>
    );
  }

  render(
    <MemoryRouter initialEntries={["/job-finder/profile?section=sources"]}>
      <AssistantProvider>
        <ProfileJobSourcesTab
          {...props}
          assistantStarterContext={{
            targetRoles: ["TypeScript Engineer", "AI Engineer"],
            locations: ["Berlin"],
            workModes: ["remote", "hybrid"],
            currentLocation: "Berlin, Germany",
            headline: "Staff Full-Stack Engineer",
          }}
        />
        <AssistantStateProbe />
      </AssistantProvider>
    </MemoryRouter>,
  );

  const cta = screen.getByRole("button", { name: "Find sites with Assistant" });
  fireEvent.click(cta);

  const state = JSON.parse(
    screen.getByTestId("assistant-probe").textContent ?? "{}",
  ) as {
    open: boolean;
    prefill: { text: string; sendNow: boolean } | null;
  };
  expect(state.open).toBe(true);
  expect(state.prefill?.sendNow).toBe(false);
  expect(state.prefill?.text).toContain("TypeScript Engineer / AI Engineer");
  expect(state.prefill?.text).toContain("remote");
  expect(state.prefill?.text).toContain("Berlin");
  expect(state.prefill?.text).toContain("I live in Berlin, Germany.");
  expect(state.prefill?.text).toContain("Leave my sites unchanged");
  expect(state.prefill?.text).not.toContain("Berlin / Berlin, Germany");

  // Empty profile still yields a clean starter prompt.
  expect(buildFindJobSitesStarterPrompt()).toContain("Read my profile");
});

test("site research keeps home distinct from every preferred place and role", () => {
  const prompt = buildFindJobSitesStarterPrompt({
    targetRoles: ["Designer", "Artist", "Strategist", "Producer"],
    locations: ["Vienna", "London", "Madrid", "Dublin"],
    currentLocation: "Prague",
  });
  expect(prompt).toContain("Producer");
  expect(prompt).toContain("I live in Prague.");
  expect(prompt).toContain("Dublin");
  expect(prompt).not.toContain("find and add");
});

test("the selected site's detail offers its site account and profile setup above the fold", async () => {
  createJobSitesStore(store).add({ text: "https://first.example.test/jobs" });
  render(<ProfileJobSourcesTab {...props} />);
  const card = await screen.findByTestId("site-account-card");
  const detail = screen.getByRole("region", { name: "Site details" });
  expect(detail.contains(card)).toBe(true);
  expect(card.getAttribute("data-status")).toBe("none");
  expect(
    detail.querySelector("header")?.nextElementSibling?.firstElementChild,
  ).toBe(card);
  expect(
    screen.getByRole("button", { name: "Set up with AI" }).getAttribute("type"),
  ).toBe("button");
  expect(screen.getByRole("button", { name: "Sign in yourself" })).toBeTruthy();
});

test("a linked site opens its account card even off the first page and outside the filter", async () => {
  const sites = createJobSitesStore(store);
  sites.add({
    text: Array.from(
      { length: 60 },
      (_, index) =>
        `https://board-${String(index).padStart(3, "0")}.example.test/jobs`,
    ).join("\n"),
  });
  const page = await window.nestor.jobs.run("list_sites", {
    text: "board-055",
    filter: "all",
    sort: "label",
    limit: 25,
  });
  const target = page.rows[0]!;
  const first = (
    await window.nestor.jobs.run("list_sites", {
      text: "",
      filter: "all",
      sort: "label",
      limit: 25,
    })
  ).rows[0]!;
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  render(
    <MemoryRouter
      initialEntries={[`/job-finder/profile?section=sources&site=${target.id}`]}
    >
      <ProfileJobSourcesTab {...props} requestedFilter="needs_attention" />
    </MemoryRouter>,
  );
  // The empty pane holds the region until the site loads, so read it fresh.
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Site details" }).querySelector("h2")
        ?.textContent,
    ).toBe(target.label),
  );
  const card = await screen.findByRole("region", {
    name: "Account and profile on this site",
  });
  await waitFor(() => expect(document.activeElement).toBe(card));
  expect(scrollIntoView).toHaveBeenCalled();
  expect(
    requests.some(
      (request) =>
        request.name === "get_site" &&
        (request.input as { id: number }).id === target.id,
    ),
  ).toBe(true);
  // A new filter starts from its own first row, as before.
  fireEvent.change(screen.getByRole("combobox", { name: "Site filter" }), {
    target: { value: "all" },
  });
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Site details" }).querySelector("h2")
        ?.textContent,
    ).toBe(first.label),
  );
});

test("Check selected sends exactly the ticked sites to the bulk site check", async () => {
  const sites = createJobSitesStore(store);
  sites.add({
    text: [
      "https://alpha.example.test/jobs",
      "https://bravo.example.test/jobs",
      "https://charlie.example.test/jobs",
    ].join("\n"),
  });
  const onCheckSites = vi.fn();
  const { container, rerender } = render(
    <ProfileJobSourcesTab {...props} onCheckSites={onCheckSites} />,
  );
  await waitFor(() =>
    expect(container.querySelectorAll("[data-list-row-id]").length).toBe(3),
  );
  const first = sites.get(1)!;
  const third = sites.get(3)!;
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: `Select ${first.label}` }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: `Select ${third.label}` }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Check 2 selected" }));
  await waitFor(() => expect(onCheckSites).toHaveBeenCalledTimes(1));
  expect(onCheckSites).toHaveBeenCalledWith([
    { id: String(first.id), label: first.label },
    { id: String(third.id), label: third.label },
  ]);
  // Checking leaves the sites as they were: nothing turned on or off.
  expect(sites.counts().enabled).toBe(3);

  // While one check runs, another waits for it.
  rerender(
    <ProfileJobSourcesTab
      {...props}
      isSiteCheckRunning
      onCheckSites={onCheckSites}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: `Select ${first.label}` }),
  );
  expect(
    screen.getByRole("button", { name: "Check 1 selected" }).hasAttribute("disabled"),
  ).toBe(true);
});

test("Check selected with Select all reads every matching site but the unticked ones, across pages", async () => {
  const sites = createJobSitesStore(store);
  sites.add({
    text: Array.from(
      { length: 130 },
      (_, index) =>
        `https://board-${String(index).padStart(3, "0")}.example.test/jobs`,
    ).join("\n"),
  });
  const targets = await readSelectedSites({
    text: "",
    filter: "all",
    sort: "label",
    selection: { all: true, ids: new Set([2]), anchor: null },
  });
  expect(targets).toHaveLength(129);
  expect(targets.some((target) => target.id === "2")).toBe(false);
});
