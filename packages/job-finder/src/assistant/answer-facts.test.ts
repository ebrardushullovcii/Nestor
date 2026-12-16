import type { WaitingQuestion, SavedFormAnswersPage } from "@nestor/contracts";
import { expect, it } from "vitest";
import { createHandleStore } from "./handle-store";
import { waitingQuestionFacts, savedAnswerFacts } from "./answer-facts";
import { readPageCharacters, RESULT_DATA_LIMIT_CHARS } from "./tool-kit";

function field(
  id: number,
  extras: Partial<WaitingQuestion> = {},
): WaitingQuestion {
  return {
    taskId: 4,
    jobId: 100 + id,
    attempt: 1,
    applicationId: id,
    title: `Designer ${id}`,
    company: "Aperture",
    location: "London",
    openedAt: "2026-12-01T13:14:15.000Z",
    prompt: "Can you relocate?",
    fieldPrompts: ["Can you relocate?"],
    input: "choice",
    scope: { country: "GB", siteOrigin: "https://example.test" },
    options: ["Yes", "No"],
    hasDraft: false,
    ...extras,
  };
}

it("shares exact question text while keeping all distinct form and role facts", () => {
  const rows = [
    field(1),
    field(2, { company: "Summit", location: "Bath", attempt: 3 }),
    field(3, {
      fieldPrompts: ["Can you relocate?", "When could you relocate?"],
    }),
    field(4, { scope: { country: "IR", siteOrigin: "https://other.test" } }),
    field(5, { options: ["Yes", "No", "Unsure"] }),
    field(6, {
      askReason: { kind: "page_refused", detail: "The site asks for a date." },
    }),
    field(7, { hasDraft: true }),
    field(8, { taskId: 5 }),
  ];
  const { data } = waitingQuestionFacts(rows, createHandleStore("questions"));
  expect(data.rows).toHaveLength(7);
  expect(data.rows[0]?.roles).toEqual([
    {
      applicationId: 1,
      jobId: 101,
      company: "Aperture",
      title: "Designer 1",
      location: "London",
      attempt: 1,
    },
    {
      applicationId: 2,
      jobId: 102,
      company: "Summit",
      title: "Designer 2",
      location: "Bath",
      attempt: 3,
    },
  ]);
  expect(data.rows[1]?.otherPrompts).toEqual(["When could you relocate?"]);
  expect(data.rows[2]?.scope).toEqual(rows[3]?.scope);
  expect(data.rows[3]?.options).toEqual(rows[4]?.options);
  expect(data.rows[4]?.askReason).toEqual(rows[5]?.askReason);
  expect(data.rows[5]?.hasDraft).toBe(true);
  expect(data.rows[6]?.taskId).toBe(5);
});

it("keeps each whole question available independently when a large result needs paging", () => {
  const rows = Array.from({ length: 195 }, (_, i) =>
    field(i + 1, {
      taskId: i + 1,
      askReason: { kind: "no_source", detail: "Full explanation. ".repeat(24) },
    }),
  );
  const handles = createHandleStore("large");
  const { data } = waitingQuestionFacts(rows, handles);
  expect(JSON.stringify(data).length).toBeLessThan(RESULT_DATA_LIMIT_CHARS);
  if (!data.nextRead) throw new Error("Expected additional pages");
  const pages = [];
  for (let cursor = 0; cursor < data.remainingPages; cursor++) {
    const next = handles.read(
      data.nextRead.handle,
      cursor,
      data.nextRead.limit,
    )!;
    expect(JSON.stringify(next.items).length).toBeLessThan(
      RESULT_DATA_LIMIT_CHARS,
    );
    pages.push(...next.items);
  }
  const wide = waitingQuestionFacts(
    rows,
    handles,
    readPageCharacters(2_900_000),
  );
  expect(wide.data.nextRead).toBeUndefined();
  expect(wide.data.rows).toHaveLength(195);
  expect([...data.rows, ...pages.flat()]).toEqual(wide.data.rows);
});

it("keeps saved-answer provenance, pending confirmations and the database cursor on separate pages", () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: 60 - i,
    key: "relocate",
    kind: "other" as const,
    label: "Relocation",
    prompt: "Can you relocate?",
    preview: "answer".repeat(18),
    options: [],
    needsConfirmation: i % 2 === 0,
    scope: { country: "GB", siteOrigin: "https://example.test" },
    input: "text" as const,
    updatedAt: "2026-12-01T13:14:15.000Z",
    optionFallback: null,
  }));
  const page: SavedFormAnswersPage = {
    rows,
    nextCursor: 11,
    total: 60,
    totalCapped: false,
  };
  const handles = createHandleStore("saved");
  const { data } = savedAnswerFacts(page, handles);
  expect(data.nextCursor).toBe(11);
  if (!data.nextRead) throw new Error("Expected remaining records");
  const rest = handles.read(data.nextRead.handle, 0, data.remainingPages)!;
  expect([...data.rows, ...rest.items.flat()]).toEqual(rows);
});
