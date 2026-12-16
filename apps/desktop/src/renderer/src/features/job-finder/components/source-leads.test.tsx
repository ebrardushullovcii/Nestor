// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { SourceLeadsButton } from "./source-leads";

const { ask } = vi.hoisted(() => ({
  ask: vi.fn<(arg: { text: string }) => void>(),
}));
vi.mock("../assistant/assistant-provider", () => ({
  useAssistant: () => ({ openWith: ask }),
}));

afterEach(() => {
  cleanup();
  ask.mockClear();
  Reflect.deleteProperty(window, "nestor");
});

const lead = (label: string) => ({
  label,
  url: "https://careers.test/" + label,
  jobs: 3,
  goodFits: 2,
  example: {
    title: label + " developer",
    location: "Remote",
    jobId: 10,
    fitScore: 74,
  },
});
const acorn = lead("Acorn");
const elm = lead("Elm");
function CurrentRoute() {
  const location = useLocation();
  return (
    <div data-testid="route">
      {location.pathname}
      {location.search}
    </div>
  );
}

function setup() {
  const added = [{ ...acorn, id: 22 }];
  let fail = false;
  const command = vi.fn(() => Promise.resolve());
  const run = vi.fn(
    (
      name: string,
      args: {
        url?: string;
        cursor?: string | null;
        text?: string;
        sites?: { ids: number[] };
      },
    ) =>
      Promise.resolve().then(() => {
        if (fail) throw new Error("SQLITE_BUSY");
        if (name === "preview_source_lead") {
          const openings = Array.from({ length: 7 }, (_, index) => ({
            title: "Role " + index,
            location: index === 6 ? "Oslo" : "Vienna",
            url: acorn.url + "/" + index,
            postedAt: null,
            savedJobId: index === 1 ? 111 : null,
          }));
          return {
            checkedAt: "2026-12-12T10:00:00Z",
            count: args.url === elm.url ? null : openings.length,
            evidence: args.url === elm.url ? null : "feed",
            warning: args.url === elm.url ? "Feed unavailable" : null,
            openings: args.url === elm.url ? [] : openings,
          };
        }
        if (name === "get_job") return { id: 772, stage: "shortlisted" };
        if (name === "save_source_openings")
          return {
            saved: [
              { url: acorn.url + "/3", added: true, stage: "found", id: 772 },
            ],
            missing: [],
          };
        if (name === "list_source_leads")
          return args.cursor || args.text
            ? { rows: [elm], total: 2, nextCursor: null }
            : { rows: [acorn], total: 2, nextCursor: "next" };
        if (name === "add_recommended_sites")
          return {
            added,
            skippedDuplicates: [{ label: "Elm" }],
            invalid: [],
            undoId: 33,
          };
        if (name === "match_recommended_sites")
          return [{ url: acorn.url, saved: { ...added[0], enabled: true } }];
        if (name === "search_status") return { search: null };
        if (name === "start_search") return { search: { settings: args } };
        if (name === "undo_site_change") return { changed: 1, skipped: 0 };
        throw new Error(name);
      }),
  );
  const browser = {
    command,
    getState: () => Promise.resolve({ phase: "closed" }),
  };
  Object.assign(window, { nestor: { jobs: { run }, browser } });
  render(
    <MemoryRouter>
      <SourceLeadsButton />
      <CurrentRoute />
    </MemoryRouter>,
  );
  expect(run).not.toHaveBeenCalled();
  return {
    run,
    command,
    fail: (value: boolean) => {
      fail = value;
    },
  };
}

const click = async (name: string) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const pick = async (name: string) =>
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select " + name }),
  );

it("uses only the selected history across pages and rechecks the actual additions before searching", async () => {
  const { run, command } = setup();
  await click("Find more sites");
  await pick("Acorn");
  await click("Next");
  await pick("Elm");
  await click("Review selected (2)");
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(run.mock.calls.every(([name]) => name === "list_source_leads")).toBe(
    true,
  );
  await click("Add 2 sites");
  await screen.findByText("Already saved · Elm");
  expect(run).toHaveBeenCalledWith("add_recommended_sites", {
    fromSavedJobs: true,
    sources: [
      { url: acorn.url, label: "Acorn" },
      { url: elm.url, label: "Elm" },
    ],
  });
  expect(run.mock.calls.some(([name]) => name === "start_search")).toBe(false);
  await click("Search 1 site now");
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("start_search", {
      note: "",
      sites: { ids: [22] },
    }),
  );
  await waitFor(() =>
    expect(screen.getByTestId("route").textContent).toContain("22"),
  );
  expect(command).not.toHaveBeenCalled();
});

it("keeps prior picks through filtering, offers read-only research, and never auto-sends", async () => {
  const { run } = setup();
  await click("Find more sites");
  await pick("Acorn");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "elm" } });
  await pick("Elm");
  await click("Review selected (2)");
  await pick("Acorn");
  await click("Check with Assistant");
  expect(ask.mock.calls[0]![0].text).toContain(
    "only these selected employer boards",
  );
  expect(ask.mock.calls[0]![0].text).toContain(elm.url);
  expect(ask.mock.calls[0]![0].text).not.toContain(acorn.url);
  expect(run.mock.calls.every(([name]) => name === "list_source_leads")).toBe(
    true,
  );
});

it("recovers loading and save failures without losing picks and undoes the exact batch", async () => {
  const { run, fail } = setup();
  fail(true);
  await click("Find more sites");
  await screen.findByRole("alert");
  fail(false);
  await click("Retry");
  await pick("Acorn");
  fail(true);
  await click("Add 1 site");
  await screen.findByRole("alert");
  fail(false);
  await click("Add 1 site");
  await click("Undo");
  await screen.findByText(/Addition undone/);
  expect(run).toHaveBeenCalledWith("undo_site_change", { undoId: 33 });
  expect(run.mock.calls.some(([name]) => name === "start_search")).toBe(false);
});

it("reads public openings only on request, keeps listings paired and preserves picks when visiting a role", async () => {
  const { run, command } = setup();
  await click("Find more sites");
  await pick("Acorn");
  expect(run.mock.calls.map(([name]) => name)).toEqual(["list_source_leads"]);
  await click("Preview openings at Acorn");
  await screen.findByText(/7 openings in the public feed/);
  expect(screen.getByText(/Already saved/).textContent).toContain("Vienna");
  expect(screen.queryByText("Role 6")).toBeNull();
  await click("Next openings");
  await screen.findByText("Role 6");
  const box = screen.getByRole("searchbox", {
    name: "Filter openings at Acorn",
  });
  fireEvent.change(box, { target: { value: "Oslo Role" } });
  expect(screen.queryByText("Role 5")).toBeNull();
  await click("Role 6");
  expect(command).toHaveBeenCalledWith({ type: "open", url: acorn.url + "/6" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await click("Find more sites");
  await screen.findByText(/7 openings in the public feed/);
  expect(
    screen
      .getByRole("checkbox", { name: "Select Acorn" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    run.mock.calls.filter(([name]) => name === "preview_source_lead"),
  ).toHaveLength(1);
  expect(
    run.mock.calls.every(([name]) =>
      ["list_source_leads", "preview_source_lead"].includes(name),
    ),
  ).toBe(true);
});

it("saves just one opening, preserves board picks and follows the current stage", async () => {
  const { run, fail } = setup();
  await click("Find more sites");
  await pick("Acorn");
  await click("Preview openings at Acorn");
  await screen.findByRole("button", { name: "View saved job Role 1" });
  expect(screen.queryByRole("button", { name: "Save job Role 1" })).toBeNull();
  fail(true);
  await click("Save job Role 3");
  await screen.findByRole("alert");
  fail(false);
  await click("Save job Role 3");
  await screen.findByText("Saved to Found. Your job sites are unchanged.");
  expect(run).toHaveBeenCalledWith("save_source_openings", {
    url: acorn.url,
    openingUrls: [acorn.url + "/3"],
  });
  await click("Hide openings at Acorn");
  await click("Preview openings at Acorn");
  await click("View saved job Role 3");
  await waitFor(() =>
    expect(screen.getByTestId("route").textContent).toContain("jobId=772"),
  );
  expect(run).toHaveBeenCalledWith("get_job", { id: 772 });
  expect(
    run.mock.calls.every(([name]) =>
      [
        "list_source_leads",
        "preview_source_lead",
        "save_source_openings",
        "get_job",
      ].includes(name),
    ),
  ).toBe(true);
});

it("selects past matches across pages without checking or adding sites, then compares on request", async () => {
  const { run } = setup();
  await click("Find more sites");
  await click("Select sites with past 65+ scores");
  await screen.findByRole("button", { name: "Check selected sites (2)" });
  expect(run.mock.calls.every(([name]) => name === "list_source_leads")).toBe(
    true,
  );
  await click("Check selected sites (2)");
  await screen.findByText("Unverified");
  await click("Compare openings");
  await screen.findByRole("dialog", { name: "Compare openings" });
  await click("Back to selected sites");
  await click("Clear selection");
  await screen.findByRole("button", { name: "Add selected sites" });
  expect(
    run.mock.calls.filter(([name]) => name === "preview_source_lead"),
  ).toHaveLength(2);
  expect(
    run.mock.calls.every(([name]) =>
      ["list_source_leads", "preview_source_lead"].includes(name),
    ),
  ).toBe(true);
});

it("can check selected boards across pages and distinguishes failures from empty boards", async () => {
  const { run, fail } = setup();
  await click("Find more sites");
  await pick("Acorn");
  await click("Next");
  await pick("Elm");
  await click("Review selected (2)");
  await click("Check selected sites (2)");
  await screen.findByText("Unverified");
  expect(
    run.mock.calls
      .filter(([name]) => name === "preview_source_lead")
      .map(([, args]) => args.url),
  ).toEqual([acorn.url, elm.url]);
  await click("Preview openings at Elm");
  await screen.findByText("Feed unavailable");
  expect(screen.queryByText(/No openings reported/)).toBeNull();
  fail(true);
  await click("Check again");
  await screen.findByText(/Couldn’t reach the board/);
  fail(false);
  await click("Retry");
  await screen.findByText("Feed unavailable");
  expect(screen.getByRole("button", { name: "Add 2 sites" })).toBeDefined();
  expect(
    run.mock.calls.every(([name]) =>
      ["list_source_leads", "preview_source_lead"].includes(name),
    ),
  ).toBe(true);
});
