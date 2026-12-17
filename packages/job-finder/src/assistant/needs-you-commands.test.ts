import { expect, it, vi } from "vitest";
import {
  needsYouCommandTools,
  type RunNeedsYouCommand,
} from "./needs-you-commands";
import type { AssistantToolContext } from "./tool-kit";

it("follows the applications an answer given in chat continues, without owning them", async () => {
  const run = vi.fn((name: string) =>
    Promise.resolve(
      name === "get_need"
        ? {
            applications: [
              {
                id: 4,
                jobId: 9,
                title: "Frontend Engineer",
                company: "Quayside",
                location: "Remote",
              },
            ],
          }
        : {
            resolved: true,
            queued: 1,
            undoId: null,
            undoCount: 0,
            answerChanges: [],
          },
    ),
  ) as unknown as RunNeedsYouCommand;
  const tool = needsYouCommandTools(run).find(
    (entry) => entry.name === "answer_need",
  )!;
  const watchRun = vi.fn(() => Promise.resolve());
  const readCommand = vi.fn(() =>
    Promise.resolve({
      application: {
        id: 4,
        jobId: 9,
        title: "Frontend Engineer",
        company: "Quayside",
        state: "queued",
      },
    }),
  );
  const context = {
    session: { assertCurrent: () => undefined, watchRun },
    ports: { readCommand },
  } as unknown as AssistantToolContext;
  const result = await tool.execute(
    { id: 2, answer: "B2", remember: false },
    context,
  );
  expect(readCommand).toHaveBeenCalledWith("get_application_details", {
    id: 4,
  });
  expect(watchRun).toHaveBeenCalledWith(
    { kind: "apply_run", id: "4", jobIds: ["9"] },
    "The application the person's answer continued",
    { follow: true },
  );
  expect(result.summary).toBe(
    "Answer saved. Queued 1 for Apply. Used for the waiting applications only; not remembered for future forms. This chat continues when it is sent, fails or needs the person again.",
  );
});

it("says which answers an answer given in chat remembered for future forms", async () => {
  const run = vi.fn((name: string) =>
    Promise.resolve(
      name === "get_need"
        ? { applications: [] }
        : {
            resolved: true,
            queued: 0,
            undoId: null,
            undoCount: 0,
            answerChanges: [
              {
                id: 3,
                prompt: "Notice period in days?",
                before: null,
                after: "30",
              },
            ],
          },
    ),
  ) as unknown as RunNeedsYouCommand;
  const tool = needsYouCommandTools(run).find(
    (entry) => entry.name === "answer_need",
  )!;
  const context = {
    session: { assertCurrent: () => undefined, watchRun: vi.fn() },
    ports: { readCommand: vi.fn() },
  } as unknown as AssistantToolContext;
  const result = await tool.execute(
    { id: 2, answer: "30", remember: true },
    context,
  );
  expect(result.summary).toBe(
    'Answer saved. No applications queued. Check remaining steps before reporting progress. Remembered for future forms: "Notice period in days?".',
  );
});
