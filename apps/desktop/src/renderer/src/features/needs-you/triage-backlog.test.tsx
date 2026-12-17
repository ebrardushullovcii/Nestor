// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type {
  NeedsYouAnswerGroup,
  NeedsYouTask,
  NeedsYouTriage,
} from "@nestor/contracts";
import { ToastProvider } from "@renderer/components/ui/toast";
import { TriageWorkbench } from "./triage-workbench";
import { UNDO_MS } from "./use-triage";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const DAY = 24 * 60 * 60 * 1000;
const role = (id: number, company: string) => ({
  id,
  jobId: id + 100,
  company,
  title: "Engineer",
  location: "Remote",
});

function task(id: number, prompt: string, openedAt: number): NeedsYouTask {
  return {
    id,
    key: `key-${id}`,
    kind: "question",
    scope: { siteOrigin: "", country: "" },
    prompt,
    input: "text",
    options: [],
    answerScope: "global",
    openedAt: new Date(openedAt).toISOString(),
    blockedUrl: null,
  };
}

function group(
  lead: NeedsYouTask,
  extra: Partial<NeedsYouAnswerGroup> = {},
): NeedsYouAnswerGroup {
  const app = role(lead.id + 10, `Company ${lead.id}`);
  return {
    key: `group:${lead.id}`,
    taskIds: [lead.id],
    lead,
    unlocks: 1,
    waiting: 1,
    companies: [app.company],
    applications: [app],
    suggestedScope: "global",
    closed: false,
    oldestOpenedAt: lead.openedAt,
    newestOpenedAt: lead.openedAt,
    ...extra,
  };
}

function inbox(answerOnce: NeedsYouAnswerGroup[]): NeedsYouTriage {
  return {
    answerOnce,
    onPage: [],
    writeUpload: [],
    parked: [],
    total: answerOnce.length,
  };
}

function setup(first: NeedsYouTriage) {
  const triage = vi.fn((command: string, input: unknown) => {
    void input;
    switch (command) {
      case "undo_needs_you_bulk":
        return Promise.resolve({ changed: 1, skipped: 0 });
      case "decline_needs_you":
        return Promise.resolve({ declined: 1, queued: 1, undoId: 71 });
      case "recheck_needs_you":
        return Promise.resolve({
          resolved: 1,
          queued: 1,
          rechecking: 2,
          waiting: 0,
          undoId: 72,
        });
      case "skip_needs_you":
        return Promise.resolve({
          skipped: 1,
          closedItems: 1,
          kept: 0,
          undoId: 73,
        });
      default:
        return Promise.reject(new Error(`unexpected ${command}`));
    }
  });
  vi.stubGlobal("nestor", {
    needsYou: { triage },
    jobs: { onChange: () => () => undefined },
  });
  const refresh = vi.fn(() => Promise.resolve());
  const view = (value: NeedsYouTriage) => (
    <MemoryRouter>
      <ToastProvider>
        <TriageWorkbench
          triage={value}
          setTriage={vi.fn()}
          refresh={refresh}
          followUp={{ recipients: [], setRecipients: vi.fn(), dismiss: vi.fn() }}
        />
      </ToastProvider>
    </MemoryRouter>
  );
  const rendered = render(view(first));
  return {
    triage,
    refresh,
    rerender: (value: NeedsYouTriage) => rendered.rerender(view(value)),
  };
}

const now = Date.now();
const fresh = task(1, "What is your notice period?", now - DAY);
const older = task(2, "Rate your Kubernetes experience", now - 9 * DAY);

it("keeps fresh items on top and folds items waiting 4+ days into Older waiting", () => {
  setup(inbox([group(fresh), group(older)]));
  const answerOnce = screen.getByRole("region", { name: "Answer once" });
  expect(within(answerOnce).getByRole("article", { name: fresh.prompt })).toBeTruthy();
  expect(within(answerOnce).queryByRole("article", { name: older.prompt })).toBeNull();
  const section = screen.getByRole("region", { name: "Older waiting items" });
  expect(section.querySelector("h2")?.textContent).toBe("Older waiting items 1");
  expect(section.textContent).toContain("These have waited 4+ days.");
  // Folded away by default, so a long backlog is never a wall of cards.
  const fold = section.querySelector("details")!;
  expect(fold.open).toBe(false);
  expect(fold.querySelector("summary")?.textContent).toContain("Show 1 older item");
  // A shared card with one fresh member stays with the fresh items.
  cleanup();
  setup(
    inbox([
      group(older, {
        taskIds: [older.id, 9],
        newestOpenedAt: new Date(now - DAY).toISOString(),
      }),
    ]),
  );
  expect(screen.queryByRole("region", { name: "Older waiting items" })).toBeNull();
  expect(screen.getByRole("article", { name: older.prompt })).toBeTruthy();
});

it("says nothing new needs you when only older items wait", () => {
  setup(inbox([group(older)]));
  expect(screen.queryByRole("region", { name: "Answer once" })).toBeNull();
  expect(
    screen.getByRole("region", { name: "Older waiting items" }).textContent,
  ).toContain("Nothing new needs you.");
});

it("re-checks older items with the current profile and keeps the result and its Undo in place", async () => {
  const { triage } = setup(inbox([group(fresh), group(older)]));
  const toolbar = screen.getByRole("toolbar", { name: "Older waiting actions" });
  await act(async () => {
    fireEvent.click(
      within(toolbar).getByRole("button", {
        name: "Re-check 1 question with current profile",
      }),
    );
    await Promise.resolve();
  });
  expect(triage).toHaveBeenCalledWith("recheck_needs_you", { taskIds: [older.id] });
  // The same toolbar row now says what happened; nothing below moved.
  const status = within(toolbar).getByRole("status");
  expect(status.textContent).toContain(
    "1 question answered from your saved answers. 2 applications will read your Profile again.",
  );
  await act(async () => {
    fireEvent.click(
      within(toolbar).getByRole("button", { name: "Undo the older items change" }),
    );
    await Promise.resolve();
  });
  expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", { undoId: 72 });
  expect(within(toolbar).queryByRole("status")).toBeNull();
});

it("can recheck one selected question without clearing the rest of the inbox", async () => {
  const { triage } = setup(inbox([group(fresh), group(older)]));
  fireEvent.click(screen.getByRole("checkbox", { name: `Select ${fresh.prompt}` }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Re-check 1 selected question" }));
    await Promise.resolve();
  });
  expect(triage).toHaveBeenCalledWith("recheck_needs_you", { taskIds: [fresh.id] });
  expect(screen.queryByRole("button", { name: "Skip selected" })).toBeNull();
  expect(screen.getByRole("article", { name: fresh.prompt })).toBeTruthy();
});

it("distinguishes a linked form recheck from an application that can continue", () => {
  setup(inbox([group(fresh, { waiting: 2, unlocks: 1, linkedRechecks: 1 })]));
  expect(screen.getByText(/1 can continue · 1 needs a recheck/)).toBeTruthy();
  expect(screen.queryByText(/Continues 2 applications/)).toBeNull();
});

it("keeps an unanswered question visible when its last form failed but offers no recheck", () => {
  setup(inbox([group(older, { waiting: 0, unlocks: 0, applications: [] })]));
  const section = screen.getByRole("region", { name: "Older waiting items" });
  fireEvent.click(section.querySelector("summary")!);
  expect(within(section).getByRole("article", { name: older.prompt })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: `Select ${older.prompt}` }));
  expect(screen.queryByRole("button", { name: /Re-check/ })).toBeNull();
});

it("does not offer rechecks for drafts, closed roles or questions already being checked", () => {
  setup(inbox([
    group(older, { draft: { answer: "My draft", revision: 1, remember: false } }),
    group({ ...older, id: 3 }, { closed: true }),
    group({ ...older, id: 4 }, { rechecking: true }),
  ]));
  const toolbar = screen.getByRole("toolbar", { name: "Older waiting actions" });
  expect(within(toolbar).queryByRole("button", { name: /Re-check/ })).toBeNull();
});

it("stops only the older applications, with the exact count, and never touches fresh ones", async () => {
  const { triage } = setup(inbox([group(fresh), group(older)]));
  const toolbar = screen.getByRole("toolbar", { name: "Older waiting actions" });
  await act(async () => {
    fireEvent.click(
      within(toolbar).getByRole("button", { name: "Stop 1 older application" }),
    );
    await Promise.resolve();
  });
  expect(triage).toHaveBeenCalledWith("skip_needs_you", { taskIds: [older.id] });
  expect(within(toolbar).getByRole("status").textContent).toContain(
    "Stopped 1 older application. Nothing was sent.",
  );
  expect(screen.getByRole("article", { name: fresh.prompt })).toBeTruthy();
});

it("offers Don’t ask again beside Skip, and leaves a settled row of the same height with its own Undo", async () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const height = this.dataset.cardKey ? 212 : 0;
      return { height, width: 0, top: 0, left: 0, right: 0, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    },
  );
  const second = task(3, "Do you need visa sponsorship?", now - DAY);
  const { triage, rerender } = setup(inbox([group(fresh), group(second)]));
  const card = screen.getByRole("article", { name: fresh.prompt });
  const exits = within(card).getByRole("group", { name: "Not answering" });
  expect(
    within(exits).getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Don’t ask again", "Skip job"]);
  await act(async () => {
    fireEvent.click(within(exits).getByRole("button", { name: "Don’t ask again" }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(triage).toHaveBeenCalledWith("decline_needs_you", { taskIds: [fresh.id] });
  expect(document.body.textContent).toContain(
    "Won’t ask again. 1 application continues without it.",
  );
  rerender(inbox([group(second)]));
  const settled = document.querySelector<HTMLElement>("[data-settled-card]")!;
  expect(settled.textContent).toContain("Won’t be asked again");
  expect(settled.style.minHeight).toBe("212px");
  // It sits where the card was: above the next card.
  const next = screen.getByRole("article", { name: second.prompt });
  expect(
    settled.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // Still clicking: the row stays put so nothing slides under the pointer.
  for (let i = 0; i < 12; i++) {
    fireEvent.pointerDown(document.body);
    await act(() => vi.advanceTimersByTimeAsync(1000));
  }
  expect(document.querySelector("[data-settled-card]")).toBeTruthy();
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Undo: Won’t be asked again" }),
    );
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", { undoId: 71 });
  expect(document.querySelector("[data-settled-card]")).toBeNull();
});

it("lets a settled row go once the person stops clicking", async () => {
  vi.useFakeTimers();
  const second = task(3, "Do you need visa sponsorship?", now - DAY);
  const { rerender } = setup(inbox([group(fresh), group(second)]));
  const card = screen.getByRole("article", { name: fresh.prompt });
  await act(async () => {
    fireEvent.click(within(card).getByRole("button", { name: "Skip job" }));
    await vi.advanceTimersByTimeAsync(0);
  });
  rerender(inbox([group(second)]));
  expect(
    document.querySelector("[data-settled-card]")?.textContent,
  ).toContain("Skipped 1 job");
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 1000));
  expect(document.querySelector("[data-settled-card]")).toBeNull();
});

it("shows how close a co-blocked role is and links straight to finishing it", () => {
  const app = role(40, "Acme");
  setup(
    inbox([
      group(fresh, {
        unlocks: 0,
        waiting: 1,
        applications: [app],
        companies: ["Acme"],
        alsoWaiting: [
          {
            applicationId: app.id,
            items: [{ id: 8, kind: "question", prompt: "Current city (c3)" }],
          },
        ],
      }),
    ]),
  );
  const card = screen.getByRole("article", { name: fresh.prompt });
  expect(card.querySelector("[data-unlocks]")?.textContent).toBe(
    "1 application waits · 1 more answer after this · Acme",
  );
  const still = card.querySelector("[data-still-needs]")!;
  // No raw control handle in the line.
  expect(still.textContent).toContain("Acme · Engineer also needs “Current city”");
  expect(still.textContent).not.toContain("(c3)");
  expect(
    within(card)
      .getByRole("link", { name: "Finish every step for Acme · Engineer" })
      .getAttribute("href"),
  ).toBe(`/job-finder/actions?view=application&applicationId=${app.id}`);
});

it("never shows Apply's control handles in a card's question", () => {
  setup(
    inbox([
      group(task(5, "The prior-employment question (c3) is required.", now)),
    ]),
  );
  expect(
    screen.getByRole("heading", {
      name: "The prior-employment question is required.",
    }),
  ).toBeTruthy();
});

it("names the one Profile field an answer fills instead of offering a field picker", () => {
  setup(
    inbox([
      group(task(6, "LinkedIn profile URL", now), {
        profileTarget: "linkedinUrl",
      }),
      group(task(7, "Do you consent to 720-day data retention?", now)),
    ]),
  );
  expect(screen.queryAllByRole("combobox")).toHaveLength(0);
  const linkedIn = screen.getByRole("article", { name: "LinkedIn profile URL" });
  expect(linkedIn.querySelector("[data-profile-target]")?.textContent).toContain(
    "Also updates LinkedIn in Profile.",
  );
  const retention = screen.getByRole("article", {
    name: "Do you consent to 720-day data retention?",
  });
  // A question that is no Profile field has no Profile control at all.
  expect(retention.querySelector("[data-profile-target]")).toBeNull();
});
