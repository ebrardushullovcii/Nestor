// @vitest-environment jsdom
import { AssistantMessageSchema } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssistantMessageParts } from "./assistant-message-parts";
import { restoreCardReviews } from "./card-review";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "nestor");
});

const first = {
  label: "Acorn",
  url: "https://acorn.test/jobs",
  reason: "Remote-first engineering.",
  region: "Europe",
};
const second = { label: "Elm", url: "https://elm.test/careers" };
const old = { label: "Ivy", url: "https://ivy.test/jobs" };
const summary = "Software employers in Europe";
const message = AssistantMessageSchema.parse({
  id: "m",
  conversationId: "c",
  role: "assistant",
  origin: "sidebar",
  createdAt: "2026-12-09T12:00:00.000Z",
  parts: [
    {
      type: "recommended_sources",
      summary,
      sources: [
        {
          ...first,
          example: {
            title: "UI engineer",
            url: "https://acorn.test/jobs/2",
            location: "Lisbon",
          },
        },
        second,
        old,
      ],
    },
  ],
});

it("reopens only the chosen postings and the exact failed pick without checking boards or saving on load", async () => {
  const run = vi.fn((name: string, input: { urls?: string[] }) => {
    if (name === "match_recommended_sites")
      return Promise.resolve(
        input.urls!.map((url) => ({ url, identity: url, saved: null })),
      );
    if (name === "saved_jobs_by_url")
      return Promise.resolve([{ url: first.url + "/3", id: 72 }]);
    if (name === "save_source_openings")
      return Promise.resolve({
        saved: [{ id: 73, url: second.url + "/4", added: true }],
        missing: [],
      });
    throw Error(name);
  });
  const saveCardReview = vi.fn().mockResolvedValue(undefined);
  Object.assign(window, {
    nestor: {
      jobs: { run, onChange: () => () => undefined },
      assistant: { saveCardReview },
    },
  });
  const restored = AssistantMessageSchema.parse(message);
  const pick = (board: string, id: number, title: string) => ({
    board,
    url: board + "/" + id,
    title,
    location: "Lisbon",
    postedAt: null,
    checked: 1797066000000,
  });
  restoreCardReviews({
    messages: [restored],
    cardReviews: [
      {
        type: "recommended_sources",
        conversationId: "c",
        messageId: "m",
        partIndex: 0,
        choices: [[old.url, false]],
        comparing: [first.url, second.url],
        picks: [
          pick(first.url, 3, "Saved"),
          {
            ...pick(second.url, 4, "Other"),
            problem: "Temporarily unavailable",
          },
        ],
        batches: [],
      },
    ],
  });
  render(
    <AssistantMessageParts
      actions={{
        onUndo: vi.fn(),
        onAnswer: vi.fn(),
        onResolveProposal: vi.fn(),
        onOpenRoute: vi.fn(),
      }}
      message={restored}
    />,
  );
  await screen.findByRole("button", { name: "Retry 1 selected" });
  expect(screen.getByText("Temporarily unavailable")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /View saved job Saved at Acorn/ }),
  ).toBeTruthy();
  expect(run.mock.calls.map(([name]) => name).sort()).toEqual([
    "match_recommended_sites",
    "saved_jobs_by_url",
  ]);
  expect(saveCardReview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Retry 1 selected"));
  await screen.findByText("1 saved to Found.");
  expect(
    run.mock.calls.filter(([name]) => name === "save_source_openings"),
  ).toEqual([
    [
      "save_source_openings",
      { url: second.url, openingUrls: [second.url + "/4"] },
    ],
  ]);
  fireEvent.click(screen.getByText("Back to sites"));
  await waitFor(() => expect(saveCardReview).toHaveBeenCalled());
  expect(saveCardReview.mock.lastCall?.[0]).toMatchObject({
    choices: [[old.url, false]],
    comparing: null,
  });
  expect(
    screen
      .getByRole("checkbox", { name: "Add Ivy" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

function mount() {
  const existing = { ...old, id: 40, enabled: false };
  const added = { ...first, id: 41, enabled: true };
  let saved = false;
  let jobSaved = false;
  let fail = false;
  const run = vi.fn(
    (command: string, input: { urls?: string[]; sites?: { ids: number[] } }) =>
      Promise.resolve().then(() => {
        if (command === "match_recommended_sites") {
          return input.urls!.map((url) => ({
            url,
            identity: url,
            ...(jobSaved && url === first.url
              ? { savedOpening: { id: 71, url: first.url + "/2" } }
              : {}),
            saved:
              url === old.url
                ? existing
                : saved && url === first.url
                  ? added
                  : null,
          }));
        }
        if (command === "save_source_openings") {
          if (fail) return { saved: [], missing: [first.url + "/2"] };
          jobSaved = true;
          return {
            saved: [{ id: 71, stage: "found", added: true }],
            missing: [],
          };
        }
        if (command === "get_job") return { id: 71, stage: "shortlisted" };
        if (command === "add_recommended_sites") {
          if (fail) throw Error("SQLITE_BUSY");
          saved = true;
          return {
            added: [added],
            skippedDuplicates: [],
            invalid: [],
            undoId: 54,
          };
        }
        if (command === "undo_site_change") {
          saved = false;
          return { changed: 1, skipped: 0 };
        }
        if (command === "search_status") return { search: null };
        if (command === "start_search") return { search: { settings: input } };
        throw Error("Unexpected command");
      }),
  );
  Object.assign(window, {
    nestor: {
      assistant: { saveCardReview: vi.fn().mockResolvedValue(undefined) },
      jobs: { run, onChange: () => () => undefined },
    },
  });
  const actions = {
    onUndo: vi.fn(),
    onReadSites: vi.fn(() => Promise.resolve(new Map([[41, true]]))),
    onOpenRoute: vi.fn(),
    onAnswer: vi.fn(),
    onResolveProposal: vi.fn(),
  };
  const show = () =>
    render(<AssistantMessageParts actions={actions} message={message} />);
  const view = show();
  return {
    actions,
    run,
    show,
    view,
    setFail: (value: boolean) => {
      fail = value;
    },
  };
}

it("keeps just the selected opening and reopens it at its current stage after reload", async () => {
  const { run, actions, view, show, setFail } = mount();
  await screen.findByText("In Job sites · Off");
  const save = () =>
    screen.getByRole("button", { name: "Save job UI engineer" });
  setFail(true);
  fireEvent.click(save());
  await screen.findByText(/board didn’t return this opening/);
  setFail(false);
  fireEvent.click(save());
  await screen.findByText("Saved to Found. Your job sites are unchanged.");
  expect(run).toHaveBeenCalledWith("save_source_openings", {
    url: first.url,
    openingUrls: [first.url + "/2"],
  });
  view.unmount();
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "View saved job UI engineer" }),
  );
  await waitFor(() =>
    expect(actions.onOpenRoute).toHaveBeenCalledWith(
      "/job-finder/review-queue?jobId=71",
    ),
  );
  expect(run.mock.calls.map(([name]) => name)).toEqual([
    "match_recommended_sites",
    "save_source_openings",
    "save_source_openings",
    "match_recommended_sites",
    "get_job",
  ]);
});

it("previews evidence, adds just the chosen site and keeps disabled sites untouched through search and Undo", async () => {
  const { run, actions } = mount();
  await screen.findByText("In Job sites · Off");
  expect(screen.getByText("UI engineer · Lisbon")).toBeTruthy();
  expect(run.mock.calls).toEqual([
    [
      "match_recommended_sites",
      {
        urls: [first.url, second.url, old.url],
        examples: [first.url + "/2", null, null],
      },
    ],
  ]);
  fireEvent.click(screen.getByRole("checkbox", { name: "Add Elm" }));
  fireEvent.click(screen.getByRole("button", { name: "Add 1 site" }));
  const search = await screen.findByRole("button", {
    name: "Search 1 site now",
  });
  expect(run).toHaveBeenCalledWith("add_recommended_sites", {
    sources: [first],
    requestSummary: summary,
  });
  expect(run.mock.calls.some(([name]) => name === "start_search")).toBe(false);
  const browserCommand = vi.fn().mockResolvedValue({});
  (window as unknown as { nestor: Record<string, unknown> }).nestor.browser = {
    getState: vi.fn().mockResolvedValue({
      phase: "ready",
      presentation: "peek",
      tabs: [],
    }),
    command: browserCommand,
  };
  fireEvent.click(search);
  await waitFor(() => expect(actions.onOpenRoute).toHaveBeenCalledTimes(1));
  expect(browserCommand).toHaveBeenCalledWith({ type: "minimize" });
  expect(run).toHaveBeenCalledWith("start_search", {
    note: "",
    sites: { ids: [41] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText(/Addition undone/);
  expect(run).toHaveBeenCalledWith("undo_site_change", { undoId: 54 });
  expect(
    screen
      .getByRole("checkbox", { name: "Add Elm" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(screen.getByText("In Job sites · Off")).toBeTruthy();
});

it("keeps the choice on a failed save and reads durable additions on a new mount", async () => {
  const { run, show, view, setFail } = mount();
  await screen.findByText("In Job sites · Off");
  setFail(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Add Elm" }));
  fireEvent.click(screen.getByRole("button", { name: "Add 1 site" }));
  await screen.findByRole("status");
  expect(screen.queryByText(/SQLITE_BUSY/)).toBeNull();
  setFail(false);
  fireEvent.click(screen.getByRole("button", { name: "Add 1 site" }));
  await screen.findByRole("button", { name: "Undo" });
  view.unmount();
  show();
  await screen.findByText("In Job sites");
  expect(screen.queryByRole("checkbox", { name: "Add Acorn" })).toBeNull();
  expect(
    run.mock.calls.filter(([name]) => name === "add_recommended_sites"),
  ).toHaveLength(2);
});

it("keeps board choices, completed checks and pending saves with their own recommendation", async () => {
  const run = vi.fn();
  Object.assign(window, {
    nestor: {
      assistant: { saveCardReview: vi.fn().mockResolvedValue(undefined) },
      jobs: { run, onChange: () => () => undefined },
    },
  });
  const actions = {
    recommendationDrafts: new Map(),
    onUndo: vi.fn(),
    onOpenRoute: vi.fn(),
    onAnswer: vi.fn(),
    onResolveProposal: vi.fn(),
  };
  const url = first.url + "/3";
  const matches = [first, second, old].map(({ url }) => ({
    url,
    identity: url,
    saved: null,
  }));
  const preview = {
    checkedAt: "2026-12-12T09:00:00Z",
    count: 1,
    warning: null,
    evidence: "feed",
    openings: [
      {
        title: "Designer",
        location: "Lisbon",
        url,
        postedAt: null,
        savedJobId: null,
      },
    ],
  };
  let resume!: (result: typeof preview) => void;
  let finish!: () => void;
  let checks = 0;
  let attempts = 0;
  run.mockImplementation(async (name: string) => {
    if (name === "match_recommended_sites") return matches;
    if (name === "saved_jobs_by_url") return [];
    if (name === "preview_source_lead") {
      if (++checks === 1)
        return new Promise((resolve) => {
          resume = resolve;
        });
      return preview;
    }
    if (name === "save_source_openings") {
      if (++attempts === 1)
        return new Promise((_, reject) => {
          finish = () => reject(Error("offline"));
        });
      return { saved: [{ id: 18, url, added: true }], missing: [] };
    }
    throw Error("Unexpected command");
  });
  const chat = (conversationId: string, id = "m") => (
    <AssistantMessageParts
      actions={actions}
      message={{ ...message, conversationId, id }}
    />
  );
  const { rerender } = render(chat("one"));
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  await screen.findByText("Add 3 sites");
  for (const name of ["Add Elm", "Add Ivy"])
    fireEvent.click(screen.getByRole("checkbox", { name }));
  click("Compare openings");
  await screen.findByText("Stop checking");
  rerender(chat("two"));
  await screen.findByText("Add 3 sites");
  resume(preview);
  rerender(chat("one"));
  click("Continue checking");
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select Designer at Acorn" }),
  );
  click("Back to sites");
  await screen.findByText("Add 1 site");
  click("Compare openings");
  click("Save 1 to Found");
  rerender(chat("one", "follow-up"));
  await screen.findByText("Add 3 sites");
  expect(screen.queryByText("Save 1 to Found")).toBeNull();
  rerender(chat("one"));
  expect(
    screen
      .getByRole("button", { name: "Save 1 to Found" })
      .hasAttribute("disabled"),
  ).toBe(true);
  finish();
  await screen.findByText("Retry 1 selected");
  click("Retry 1 selected");
  await screen.findByText("1 saved to Found.");
  expect(
    run.mock.calls.filter(([name]) => name === "preview_source_lead"),
  ).toEqual(Array(2).fill(["preview_source_lead", { url: first.url }]));
  expect(
    run.mock.calls.filter(([name]) => name === "save_source_openings"),
  ).toEqual(
    Array(2).fill([
      "save_source_openings",
      { url: first.url, openingUrls: [url] },
    ]),
  );
  expect(screen.getByText("View saved")).toBeDefined();
});

it("flags stale example postings older than 30 days on the recommendation card", async () => {
  const staleMessage = AssistantMessageSchema.parse({
    id: "m_stale",
    conversationId: "c",
    role: "assistant",
    origin: "sidebar",
    createdAt: "2026-12-15T12:00:00.000Z",
    parts: [
      {
        type: "recommended_sources",
        summary: "Checked candidate boards",
        sources: [
          {
            label: "StaleCo",
            url: "https://boards.greenhouse.io/staleco",
            reason: "Direct Greenhouse feed; 0 posted <=30d of 57 total.",
            example: {
              title: "Staff Engineer",
              url: "https://boards.greenhouse.io/staleco/jobs/1",
              location: "Remote",
              posted: "2021-11-26T23:47:03.695-06:00",
            },
          },
          {
            label: "FreshCo",
            url: "https://jobs.ashbyhq.com/freshco",
            reason: "Direct Ashby feed; 8 posted <=30d of 12 total.",
            example: {
              title: "AI Engineer",
              url: "https://jobs.ashbyhq.com/freshco/2",
              location: "Remote EU",
              posted: "2 days ago",
            },
          },
        ],
      },
    ],
  });
  Object.assign(window, {
    nestor: {
      assistant: { saveCardReview: vi.fn().mockResolvedValue(undefined) },
      jobs: {
        run: vi.fn((name: string, input: { urls?: string[] }) =>
          Promise.resolve(
            name === "match_recommended_sites"
              ? input.urls!.map((url) => ({ url, identity: url, saved: null }))
              : [],
          ),
        ),
        onChange: () => () => undefined,
      },
    },
  });
  render(
    <AssistantMessageParts
      actions={{
        onUndo: vi.fn(),
        onAnswer: vi.fn(),
        onResolveProposal: vi.fn(),
        onOpenRoute: vi.fn(),
      }}
      message={staleMessage}
    />,
  );
  await screen.findByText("Add 2 sites");
  expect(screen.getByText(/posted Nov 26, 2021/u)).toBeTruthy();
  expect(screen.getByText(/posted 2 days ago/u)).toBeTruthy();
  const badges = document.querySelectorAll("[data-example-stale]");
  expect(badges).toHaveLength(1);
  expect(badges[0]?.textContent).toBe("Older than 30d");
});
