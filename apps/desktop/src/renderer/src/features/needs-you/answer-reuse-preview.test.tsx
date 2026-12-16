// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Profiler } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type {
  NeedsYouDetails,
  NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { ToastProvider } from "@renderer/components/ui/toast";
import { TaskPane } from "./task-pane";

type Matches = NeedsYouTriageCommandOutput<"preview_answer_reuse">;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the preview tied to the selected answer and scope on every commit", async () => {
  const extra = {
    id: 3,
    jobId: 3,
    company: "Indigo",
    title: "Engineer",
    location: "Remote",
  };
  const details: NeedsYouDetails = {
    task: {
      id: 1,
      kind: "question",
      key: "employers",
      prompt: "How many employers?",
      input: "choice",
      options: Array.from({ length: 10 }, (_, i) => String(i)),
      scope: { siteOrigin: "https://board.example.test", country: "US" },
      openedAt: "2026-12-01T00:00:00Z",
      blockedUrl: null,
    },
    applications: [1, 2].map((id) => ({
      ...extra,
      title: "Analyst",
      id,
      jobId: id,
      state: "needs_you" as const,
    })),
    draft: { answer: "3", remember: true, revision: 1 },
  };
  const replies: ((rows: Matches) => void)[] = [];
  const triage = vi.fn(
    () => new Promise<Matches>((resolve) => replies.push(resolve)),
  );
  function reply(index: number, rows: Matches) {
    return act(() => Promise.resolve().then(() => replies[index]!(rows)));
  }
  vi.stubGlobal("nestor", {
    jobs: { onChange: () => () => undefined },
    needsYou: {
      run: (name: string) =>
        Promise.resolve(
          name === "get_need" ? details : { saved: true, revision: 2 },
        ),
      triage,
    },
  });

  // Inspect commits before passive effects can clear a stale recipient.
  const commits: (string | null)[] = [];
  render(
    <MemoryRouter>
      <ToastProvider>
        <Profiler
          id="preview"
          onRender={() => {
            commits.push(
              screen.queryByText(/Also answers/)?.textContent ?? null,
            );
          }}
        >
          <TaskPane id={1} onEditing={vi.fn()} onResolved={vi.fn()} />
        </Profiler>
      </ToastProvider>
    </MemoryRouter>,
  );
  const zero = await screen.findByRole("radio", { name: "0" });
  await reply(0, [extra]);
  const recipient = "Also answers an open question for Engineer at Indigo.";
  expect(screen.getByText(recipient)).toBeTruthy();

  commits.length = 0;
  fireEvent.click(zero);
  expect(commits).not.toContain(recipient);
  expect(screen.getByText("Checking other open questions…")).toBeTruthy();
  await reply(1, []);
  expect(
    screen.getByText("No other open questions match this answer."),
  ).toBeTruthy();

  commits.length = 0;
  fireEvent.click(screen.getByRole("radio", { name: "3" }));
  expect(commits[0]).toBe(recipient);
  commits.length = 0;
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "global" },
  });
  expect(commits).not.toContain(recipient);
  expect(triage).toHaveBeenLastCalledWith("preview_answer_reuse", {
    taskIds: [1],
    answer: "3",
    answerScope: "global",
  });
  await reply(3, []);
  await reply(2, [extra]);
  expect(
    screen.getByText("No other open questions match this answer."),
  ).toBeTruthy();
});
