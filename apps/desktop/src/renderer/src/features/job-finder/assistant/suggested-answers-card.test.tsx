// @vitest-environment jsdom
import {
  AssistantMessageSchema,
  type AssistantAnswerReview,
  AssistantSuggestedAnswersPartSchema,
  NEEDS_YOU_TRIAGE_COMMANDS,
  WaitingQuestionSchema,
} from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AssistantMessageParts } from "./assistant-message-parts";
import { SuggestedAnswersCard } from "./suggested-answers-card";
import { forgetAnswerReviews } from "./suggested-answer-draft";
import { restoreCardReviews } from "./card-review";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "nestor");
});
const first = {
  taskId: 1,
  applicationId: 11,
  attempt: 1,
  jobId: 10,
  openedAt: "2026-01-01T00:00:00.000Z",
  company: "Synthetic",
  title: "Engineer",
  location: "Prague",
  prompt: "Notice?",
  fieldPrompts: ["Notice?"],
  input: "text",
  options: [],
  scope: {},
  hasDraft: false,
  answer: "Two weeks",
  evidence: "Confirmed availability in Profile.",
};
const part = AssistantSuggestedAnswersPartSchema.parse({
  type: "suggested_answers",
  suggestions: [
    first,
    { ...first, applicationId: 12, jobId: 11, title: "Developer" },
  ],
});
function renderCard() {
  const run = vi.fn().mockResolvedValue(part.suggestions);
  const triage = vi.fn();
  Object.defineProperty(window, "nestor", {
    value: { needsYou: { run, triage } },
    configurable: true,
  });
  render(<SuggestedAnswersCard part={part} />);
  fireEvent.click(screen.getByRole("button", { name: "Review 2 answers" }));
  return { run, triage };
}
it("keeps changes local until selected, binds approval to the edited role and keeps Undo after a start failure", async () => {
  const { run, triage } = renderCard();
  const controls = await screen.findAllByRole("textbox");
  expect(run).toHaveBeenCalledWith("read_need_questions", { taskIds: [1] });
  fireEvent.change(controls[0]!, { target: { value: "20 days" } });
  expect(screen.getByText("Edited by you")).toBeTruthy();
  expect(screen.getAllByText(first.evidence)).toHaveLength(1);
  fireEvent.click(screen.getByText("Restore suggestion"));
  expect((controls[0] as HTMLTextAreaElement).value).toBe("Two weeks");
  fireEvent.change(controls[0]!, { target: { value: "Three weeks" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Engineer/ }));
  expect(triage).not.toHaveBeenCalled();
  triage.mockResolvedValueOnce({
    saved: ["1/11"],
    queued: 1,
    changed: [],
    undoId: 31,
    applyStartError: "Browser unavailable",
  });
  run.mockResolvedValueOnce([part.suggestions[1]]);
  fireEvent.click(screen.getByText("Save and continue (1)"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Answers saved",
  );
  expect(triage).toHaveBeenCalledExactlyOnceWith("answer_reviewed_questions", {
    answers: [
      {
        question: WaitingQuestionSchema.parse(first),
        answer: "Three weeks",
      },
    ],
  });
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  triage.mockResolvedValueOnce({ changed: 1, skipped: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(2));
  expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", {
    undoId: 31,
  });
});
it("rechecks an old conversation before offering answers and leaves newer drafts alone", async () => {
  const { run, triage } = renderCard();
  await screen.findByText("Select all");
  fireEvent.click(screen.getByText("Cancel"));
  run.mockResolvedValueOnce(
    part.suggestions.map((row, i) =>
      i ? { ...row, attempt: 2 } : { ...row, hasDraft: true },
    ),
  );
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByText(/You have a draft/);
  expect(screen.getByText(/question changed/)).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(triage).not.toHaveBeenCalled();
});

function conversations(
  saveCardReview = vi
    .fn<(review: AssistantAnswerReview) => Promise<void>>()
    .mockResolvedValue(undefined),
) {
  const run = vi.fn().mockResolvedValue(part.suggestions);
  const triage = vi.fn();
  const applicationsForJobs = vi.fn().mockResolvedValue(
    part.suggestions.map((row) => ({
      ...row,
      id: row.applicationId,
      state: "queued",
    })),
  );
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      needsYou: { run, triage },
      assistant: { saveCardReview },
      jobs: { onChange: () => () => undefined },
      jobFinder: { applicationsForJobs },
    },
  });
  const actions = {
    onResolveProposal: vi.fn(),
    onUndo: vi.fn(),
    onAnswer: vi.fn(),
    onOpenRoute: vi.fn(),
  };
  function chat(
    conversationId: string,
    id = "message",
    parts = [part],
    saved?: AssistantAnswerReview,
  ) {
    const message = AssistantMessageSchema.parse({
      conversationId,
      id,
      parts,
      role: "assistant",
      origin: "sidebar",
      createdAt: "2026-10-02T10:00:00.000Z",
    });
    if (saved)
      restoreCardReviews({ messages: [message], cardReviews: [saved] });
    return (
      <MemoryRouter>
        <AssistantMessageParts message={message} actions={actions} />
      </MemoryRouter>
    );
  }
  return { run, triage, chat, applicationsForJobs };
}

function roleRow(key: string) {
  return within(
    screen
      .getByRole("dialog")
      .querySelector<HTMLElement>(`[data-answer-review="${key}"]`)!,
  );
}

it("restores only the unfinished review, checking for later work before allowing a save", async () => {
  const write = vi
    .fn<(review: AssistantAnswerReview) => Promise<void>>()
    .mockResolvedValue(undefined);
  const { chat, run, triage } = conversations(write);
  const conversationId = "restart";
  const { unmount } = render(chat(conversationId));
  fireEvent.click(screen.getByText("Review 2 answers"));
  fireEvent.click(await screen.findByText("Select all"));
  fireEvent.change(roleRow("1/11").getByRole("textbox"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByText("Cancel"));
  await screen.findByText(/Draft saved on this device/);
  const saved = write.mock.lastCall![0];
  expect(saved).toMatchObject({
    selected: ["1/11", "1/12"],
    edits: [["shared/1/11", ""]],
    batches: [],
    conversationId,
    messageId: "message",
    partIndex: 0,
  });
  unmount();
  forgetAnswerReviews(conversationId);
  run.mockResolvedValueOnce([
    part.suggestions[0],
    { ...part.suggestions[1], hasDraft: true },
  ]);
  render(chat(conversationId, "message", [part], saved));
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByText(/You have a draft/);
  expect(roleRow("1/11").getByDisplayValue("")).toBeTruthy();
  expect(screen.getByText("Save and continue (1)")).toBeTruthy();
  await waitFor(() =>
    expect(write.mock.lastCall![0].selected).toEqual(["1/11"]),
  );
  expect(triage).not.toHaveBeenCalled();
});

it("saves the newest edit after a slow write and retries a failed local save without applying", async () => {
  let release!: () => void;
  const write = vi
    .fn<(review: AssistantAnswerReview) => Promise<void>>()
    .mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error("write failed"))
    .mockResolvedValue(undefined);
  const { chat, triage } = conversations(write);
  render(chat("slow-save"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  fireEvent.click(await screen.findByText("Select all"));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const editor = roleRow("1/11").getByRole("textbox");
  fireEvent.change(editor, { target: { value: "Later" } });
  fireEvent.change(editor, { target: { value: "In May" } });
  expect(write).toHaveBeenCalledTimes(1);
  release();
  fireEvent.click(await screen.findByText("Retry saving review"));
  fireEvent.click(screen.getByText("Cancel"));
  await screen.findByText(/Draft saved on this device/);
  expect(write).toHaveBeenCalledTimes(3);
  expect(write.mock.lastCall![0].edits).toEqual([["shared/1/11", "In May"]]);
  expect(triage).not.toHaveBeenCalled();
});

it("keeps each card’s unfinished edits and selection across chats, messages and remounts", async () => {
  const { chat, triage } = conversations();
  const original = () => chat("original", "a", [part, part]);
  const { rerender, unmount } = render(original());
  const review = async (index: number) => {
    fireEvent.click(screen.getAllByText("Review 2 answers")[index]!);
    await screen.findByRole("button", { name: "Select all" });
    return roleRow("1/11");
  };
  const row = await review(0);
  fireEvent.change(row.getByRole("textbox"), { target: { value: "Later" } });
  fireEvent.click(row.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Cancel"));
  const second = await review(1);
  expect(second.getByRole("checkbox").getAttribute("aria-checked")).toBe(
    "false",
  );
  fireEvent.change(second.getByRole("textbox"), { target: { value: "Now" } });
  rerender(chat("original", "b"));
  expect((await review(0)).getByDisplayValue(first.answer)).toBeTruthy();
  rerender(chat("other", "a"));
  expect((await review(0)).getByDisplayValue(first.answer)).toBeTruthy();
  unmount();
  render(original());
  expect((await review(1)).getByDisplayValue("Now")).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  expect((await review(0)).getByDisplayValue("Later")).toBeTruthy();
  expect(screen.getByText("Save and continue (1)")).toBeTruthy();
  expect(triage).not.toHaveBeenCalled();
});

it("shows an unlisted suggestion alongside all 56 real choices and keeps a failed role edit and earlier Undo across chats", async () => {
  const { chat, run, triage } = conversations();
  const options = Array.from({ length: 56 }, (_, i) => `Country ${i + 1}`);
  const proposal = AssistantSuggestedAnswersPartSchema.parse({
    type: "suggested_answers",
    suggestions: [11, 12, 13].map((applicationId) => ({
      ...first,
      applicationId,
      jobId: applicationId,
      title: `Role ${applicationId}`,
      sharedFromApplicationId: 11,
      input: "choice",
      options,
      prompt: "Country?",
      fieldPrompts: ["Country?"],
      answer: "Elsewhere",
    })),
  });
  const rows = proposal.suggestions;
  const original = () => chat("unlisted", "m", [proposal]);
  run.mockResolvedValue(rows);
  const { rerender } = render(original());
  fireEvent.click(screen.getByText("Review 3 answers"));
  const menu = await screen.findByRole<HTMLSelectElement>("combobox");
  expect(menu.value).toBe("");
  expect(menu.selectedOptions[0]!.text).toBe("Choose a replacement…");
  expect(
    Array.from(menu.options)
      .slice(1)
      .map((o) => o.text),
  ).toEqual(options);
  expect(
    screen.getByText("Elsewhere").closest("[data-answer-unlisted]"),
  ).toBeTruthy();
  expect(screen.getByText("0 of 3 selected")).toBeTruthy();
  fireEvent.click(roleRow("1/13").getByText("Edit separately"));
  fireEvent.change(menu, { target: { value: "Country 56" } });
  fireEvent.click(roleRow("1/11").getByRole("checkbox"));
  run.mockResolvedValue(rows.slice(1));
  triage.mockResolvedValueOnce({ saved: ["1/11"], changed: [], undoId: 23 });
  fireEvent.click(screen.getByText("Save and continue (1)"));
  await screen.findByText("0 of 2 selected");
  fireEvent.click(screen.getByText("Select all"));
  triage.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'triage': Error: Choose a valid answer for reviewed question 1/13.",
    ),
  );
  fireEvent.click(screen.getByText("Save and continue (2)"));
  const error = await screen.findByRole("alert");
  expect(error.textContent).toContain("Country?");
  expect(error.textContent).toContain("Role 13");
  expect(error.textContent).not.toContain("remote method");
  expect(triage).toHaveBeenLastCalledWith("answer_reviewed_questions", {
    answers: [
      { question: WaitingQuestionSchema.parse(rows[1]), answer: "Country 56" },
      { question: WaitingQuestionSchema.parse(rows[2]), answer: "Elsewhere" },
    ],
  });
  rerender(chat("other-country"));
  expect(screen.queryByRole("alert")).toBeNull();
  rerender(original());
  expect(screen.getByRole("alert").textContent).toContain("Role 13");
  fireEvent.click(screen.getByText("Review 3 answers"));
  await screen.findByText("2 of 2 selected");
  expect(screen.getByDisplayValue("Country 56")).toBeTruthy();
  const offending = roleRow("1/13");
  expect(offending.getByText("Elsewhere")).toBeTruthy();
  expect(offending.getByText(/Edit this answer or uncheck/)).toBeTruthy();
  fireEvent.click(screen.getByText("Show answer"));
  expect(document.activeElement).toBe(offending.getByRole("combobox"));
  fireEvent.change(offending.getByRole("combobox"), {
    target: { value: "Country 5" },
  });
  expect(screen.queryByRole("alert")).toBeNull();
  triage.mockResolvedValueOnce({ changed: 1, skipped: 0 });
  run.mockResolvedValueOnce(rows);
  fireEvent.click(screen.getByText("Undo"));
  await screen.findByText("2 of 3 selected");
  expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", {
    undoId: 23,
  });
  expect(roleRow("1/13").getByDisplayValue("Country 5")).toBeTruthy();
  triage.mockResolvedValueOnce({
    saved: ["1/12", "1/13"],
    changed: [],
    undoId: 24,
  });
  run.mockResolvedValueOnce([rows[0]]);
  fireEvent.click(screen.getByText("Save and continue (2)"));
  await screen.findByText("Saved 2 answers.");
  expect(triage).toHaveBeenLastCalledWith("answer_reviewed_questions", {
    answers: [
      { question: WaitingQuestionSchema.parse(rows[1]), answer: "Country 56" },
      { question: WaitingQuestionSchema.parse(rows[2]), answer: "Country 5" },
    ],
  });
});

it("keeps mixed choices visible until removed, preserves number and date wording and leaves unchecked answers out", async () => {
  const { chat, run, triage } = conversations();
  const proposal = AssistantSuggestedAnswersPartSchema.parse({
    type: "suggested_answers",
    suggestions: [
      {
        ...first,
        input: "multi_choice",
        options: ["Red", "Blue"],
        answer: '["Blue","Gold","Green"]',
      },
      {
        ...first,
        taskId: 2,
        input: "number",
        prompt: "Years?",
        answer: "About 5 years",
      },
      { ...first, taskId: 3, prompt: "Start date?", answer: "Next Monday" },
      {
        ...first,
        taskId: 4,
        input: "boolean",
        prompt: "Relocate?",
        answer: "Sometimes",
      },
      {
        ...first,
        taskId: 5,
        input: "multi_choice",
        options: ["A", "B"],
        answer: '["A"',
      },
    ],
  });
  const rows = proposal.suggestions;
  run.mockResolvedValueOnce(rows);
  render(chat("formats", "m", [proposal]));
  fireEvent.click(screen.getByText("Review 5 answers"));
  fireEvent.click(await screen.findByText("Select all"));
  const colors = roleRow("1/11");
  expect(colors.getByText("Blue").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(colors.getByText("Red"));
  fireEvent.click(colors.getByRole("button", { name: "Remove Gold" }));
  expect(colors.getByText("Green")).toBeTruthy();
  fireEvent.click(colors.getByRole("button", { name: "Remove Green" }));
  expect(colors.queryByText("Green")).toBeNull();
  fireEvent.click(colors.getByText("Restore suggestion"));
  expect(colors.getByText("Gold")).toBeTruthy();
  fireEvent.click(colors.getByRole("button", { name: "Remove Gold" }));
  fireEvent.click(colors.getByRole("button", { name: "Remove Green" }));
  fireEvent.change(screen.getByDisplayValue("About 5 years"), {
    target: { value: "5" },
  });
  fireEvent.change(screen.getByDisplayValue("Next Monday"), {
    target: { value: "2027-01-04" },
  });
  expect(roleRow("4/11").getByText("Sometimes")).toBeTruthy();
  fireEvent.click(roleRow("4/11").getByText("No"));
  expect(roleRow("5/11").getByText('["A"')).toBeTruthy();
  fireEvent.click(roleRow("5/11").getByRole("checkbox"));
  triage.mockResolvedValueOnce({
    saved: ["1/11", "2/11", "3/11", "4/11"],
    changed: [],
    undoId: 25,
  });
  run.mockResolvedValueOnce([rows[4]]);
  fireEvent.click(screen.getByText("Save and continue (4)"));
  await screen.findByText("Saved 4 answers.");
  expect(triage).toHaveBeenCalledExactlyOnceWith("answer_reviewed_questions", {
    answers: ['["Blue"]', "5", "2027-01-04", "No"].map((answer, index) => ({
      question: WaitingQuestionSchema.parse(rows[index]),
      answer,
    })),
  });
});

it("points to a rejected shared number without discarding an independent edit", async () => {
  const { chat, run, triage } = conversations();
  const proposal = AssistantSuggestedAnswersPartSchema.parse({
    type: "suggested_answers",
    suggestions: part.suggestions.map((row) => ({
      ...row,
      input: "number",
      sharedFromApplicationId: 11,
      answer: "Two weeks",
    })),
  });
  run.mockResolvedValue(proposal.suggestions);
  render(chat("shared-number", "m", [proposal]));
  fireEvent.click(screen.getByText("Review 2 answers"));
  fireEvent.click(await screen.findByText("Select all"));
  const shared = screen.getByDisplayValue("Two weeks");
  fireEvent.click(roleRow("1/11").getByText("Edit separately"));
  const override = roleRow("1/11").getByRole("textbox");
  fireEvent.change(override, { target: { value: "10" } });
  triage.mockRejectedValueOnce(
    new Error("Choose a valid answer for reviewed question 1/12."),
  );
  fireEvent.click(screen.getByText("Save and continue (2)"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Enter a number",
  );
  expect(roleRow("1/12").getByText(/Edit the shared answer/)).toBeTruthy();
  fireEvent.change(override, { target: { value: "12" } });
  fireEvent.click(screen.getByText("Show answer"));
  expect(document.activeElement).toBe(shared);
  fireEvent.change(shared, { target: { value: "14" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(roleRow("1/11").getByDisplayValue("12")).toBeTruthy();
  expect(screen.getByText("2 of 2 selected")).toBeTruthy();
});

it("maps a command schema issue to the submitted role even when earlier rows were left out", async () => {
  const { triage } = renderCard();
  await screen.findByText("Select all");
  const row = roleRow("1/12");
  fireEvent.click(row.getByRole("checkbox"));
  fireEvent.change(row.getByRole("textbox"), {
    target: { value: "x".repeat(20001) },
  });
  triage.mockImplementationOnce((_, input) =>
    NEEDS_YOU_TRIAGE_COMMANDS.answer_reviewed_questions.input.parseAsync(input),
  );
  fireEvent.click(screen.getByText("Save and continue (1)"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Shorten this answer");
  expect(alert.textContent).toContain("Developer");
  expect(alert.textContent).not.toContain("Engineer");
  fireEvent.click(screen.getByText("Show answer"));
  expect(document.activeElement).toBe(row.getByRole("textbox"));
  fireEvent.click(row.getByRole("checkbox"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("rechecks selected roles on reopen and retains only unchanged selections after a failed read", async () => {
  const { run, triage } = renderCard();
  fireEvent.click(await screen.findByText("Select all"));
  fireEvent.click(screen.getByText("Cancel"));
  run.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  fireEvent.click(await screen.findByText("Retry"));
  await screen.findByText("Clear selection");
  fireEvent.click(screen.getByText("Cancel"));
  run.mockResolvedValueOnce([
    { ...first, hasDraft: true },
    part.suggestions[1],
  ]);
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByText(/You have a draft/);
  expect(screen.getByText("Save and continue (1)")).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Review 1 answer"));
  await screen.findByText("1 of 2 selected");
  expect(
    roleRow("1/11").getByRole("checkbox").getAttribute("aria-checked"),
  ).toBe("false");
  expect(triage).not.toHaveBeenCalled();
});

it("finishes a pending save in the returning card and retains Undo through another switch", async () => {
  const { chat, triage, run } = conversations();
  const { rerender } = render(chat("pending"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByText("Select all");
  fireEvent.click(roleRow("1/11").getByRole("checkbox"));
  let finish!: () => void;
  triage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ saved: ["1/11"], changed: [], undoId: 71 });
      }),
  );
  run.mockResolvedValueOnce([part.suggestions[1]]);
  fireEvent.click(screen.getByText("Save and continue (1)"));
  rerender(chat("elsewhere"));
  expect(screen.queryByText("Undo")).toBeNull();
  rerender(chat("pending"));
  expect(
    screen
      .getByRole("button", { name: "Review 2 answers" })
      .hasAttribute("disabled"),
  ).toBe(true);
  await act(() => Promise.resolve(finish()));
  await screen.findByText("Queued for Apply");
  rerender(chat("elsewhere"));
  expect(screen.queryByText("Undo")).toBeNull();
  rerender(chat("pending"));
  triage.mockResolvedValueOnce({ changed: 1, skipped: 0 });
  fireEvent.click(screen.getByText("Undo"));
  await screen.findByText(/Undid the reviewed answers/);
  expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", {
    undoId: 71,
  });
  expect(triage).toHaveBeenCalledTimes(2);
});

it("retains previous recipients when undoing only the last of two partial saves", async () => {
  const { chat, triage, run } = conversations();
  render(chat("partial"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByText("Select all");
  for (const [key, undoId, remaining] of [
    ["1/11", 41, [part.suggestions[1]]],
    ["1/12", 42, []],
  ] as const) {
    fireEvent.click(roleRow(key).getByRole("checkbox"));
    triage.mockResolvedValueOnce({ saved: [key], changed: [], undoId });
    run.mockResolvedValueOnce(remaining);
    fireEvent.click(screen.getByText("Save and continue (1)"));
    await waitFor(() =>
      expect(screen.queryAllByRole("checkbox")).toHaveLength(remaining.length),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled"),
      ).toBe(false),
    );
  }
  await waitFor(() =>
    expect(screen.getAllByText("Queued for Apply")).toHaveLength(2),
  );
  triage.mockResolvedValueOnce({ changed: 1, skipped: 0 });
  run.mockResolvedValueOnce([part.suggestions[1]]);
  fireEvent.click(screen.getByText("Undo"));
  await screen.findByRole("checkbox");
  expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", {
    undoId: 42,
  });
  expect(document.querySelector('[data-answer-application="11"]')).toBeTruthy();
  expect(document.querySelector('[data-answer-application="12"]')).toBeNull();
  triage.mockResolvedValueOnce({ changed: 1, skipped: 0 });
  fireEvent.click(screen.getByText("Undo"));
  await screen.findByText("Select all");
  expect(triage).toHaveBeenLastCalledWith("undo_needs_you_bulk", {
    undoId: 41,
  });
});

it("keeps the receipt and startup error visible when rereading after Save fails, then retries only the read", async () => {
  const { chat, triage, run } = conversations();
  render(chat("read-failure"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByText("Select all");
  fireEvent.change(roleRow("1/12").getByRole("textbox"), {
    target: { value: "Next month" },
  });
  fireEvent.click(roleRow("1/11").getByRole("checkbox"));
  triage.mockResolvedValueOnce({
    saved: ["1/11"],
    changed: [],
    undoId: 20,
    applyStartError: "Browser unavailable",
  });
  run
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([part.suggestions[1]]);
  fireEvent.click(screen.getByText("Save and continue (1)"));
  await screen.findByText("Retry");
  expect(screen.getByRole("alert").textContent).toContain(
    "Browser unavailable",
  );
  expect(screen.getByText("Undo")).toBeTruthy();
  await screen.findByText("Queued for Apply");
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByText("Retry"));
  await screen.findByDisplayValue("Next month");
  expect(screen.getByRole("alert").textContent).toContain(
    "Browser unavailable",
  );
  expect(triage).toHaveBeenCalledTimes(1);
});

it("reviews one proposal for 32 matching roles and sends exactly the checked values, including a separate edit", async () => {
  const { chat, run, triage } = conversations();
  const rows = Array.from({ length: 32 }, (_, i) => ({
    ...first,
    company: i < 14 ? "Synthetic" : `Other company ${i}`,
    title: `Engineer ${i}`,
    sharedFromApplicationId: 100,
    applicationId: 100 + i,
    jobId: 200 + i,
  }));
  const different = {
    ...first,
    sharedFromApplicationId: 100,
    applicationId: 99,
    jobId: 199,
    fieldPrompts: ["Notice?", "Start date?"],
  };
  const many = AssistantSuggestedAnswersPartSchema.parse({
    type: "suggested_answers",
    suggestions: [...rows, different],
  });
  run
    .mockResolvedValueOnce([...rows, different])
    .mockResolvedValueOnce([rows[0], different]);
  render(chat("linked", "m", [many]));
  fireEvent.click(screen.getByText("Review 33 answers"));
  await screen.findByText("Select all");
  expect(screen.getAllByRole("textbox")).toHaveLength(2);
  expect(screen.getAllByText(first.evidence)).toHaveLength(2);
  expect(screen.getByText("Start date?")).toBeTruthy();
  fireEvent.change(screen.getAllByRole("textbox")[0]!, {
    target: { value: "Five weeks" },
  });
  expect(screen.getByText("0 of 33 selected")).toBeTruthy();
  fireEvent.click(screen.getByText("Select all"));
  fireEvent.click(screen.getByRole("checkbox", { name: "Use answer for Engineer 0 · Synthetic · Prague — Notice?" }));
  fireEvent.click(roleRow("1/99").getByRole("checkbox"));
  const last = roleRow("1/131");
  fireEvent.click(last.getByText("Edit separately"));
  fireEvent.change(last.getByRole("textbox"), {
    target: { value: "Three weeks" },
  });
  expect(triage).not.toHaveBeenCalled();
  triage.mockResolvedValueOnce({
    saved: rows.slice(1).map((row) => "1/" + row.applicationId),
    changed: [],
    undoId: 90,
  });
  fireEvent.click(screen.getByText("Save and continue (31)"));
  await screen.findByText("Saved 31 answers.");
  expect(triage).toHaveBeenCalledExactlyOnceWith("answer_reviewed_questions", {
    answers: rows.slice(1).map((row) => ({
      question: WaitingQuestionSchema.parse(row),
      answer: row.applicationId === 131 ? "Three weeks" : "Five weeks",
    })),
  });
  expect(screen.getByDisplayValue("Five weeks")).toBeTruthy();
  expect(screen.getByDisplayValue(first.answer)).toBeTruthy();
});

it("does not apply an old selection or draft to a replacement proposal in the same message", async () => {
  const { chat, run, triage } = conversations();
  const { rerender } = render(chat("replacement"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  fireEvent.click(await screen.findByText("Select all"));
  fireEvent.change(roleRow("1/11").getByRole("textbox"), {
    target: { value: "Next month" },
  });
  const next = AssistantSuggestedAnswersPartSchema.parse({
    ...part,
    suggestions: [
      { ...first, attempt: 2, answer: "Today" },
      part.suggestions[1],
    ],
  });
  run.mockResolvedValueOnce(next.suggestions);
  rerender(chat("replacement", "message", [next]));
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByDisplayValue("Today");
  expect(screen.getByText("0 of 2 selected")).toBeTruthy();
  expect(triage).not.toHaveBeenCalled();
});

it("ignores an obsolete read from an earlier mount and shows only the exact saved role on a mixed result", async () => {
  const { chat, run, triage, applicationsForJobs } = conversations();
  const { rerender } = render(chat("mixed"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  fireEvent.click(await screen.findByText("Select all"));
  fireEvent.click(screen.getByText("Cancel"));
  let finish!: () => void;
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([]);
      }),
  );
  fireEvent.click(screen.getByText("Review 2 answers"));
  rerender(chat("other-mixed"));
  rerender(chat("mixed"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByText("Clear selection");
  await act(() => Promise.resolve(finish()));
  expect(screen.getByText("2 of 2 selected")).toBeTruthy();
  triage.mockResolvedValueOnce({
    saved: ["1/12"],
    changed: ["1/11"],
    undoId: 57,
  });
  run.mockResolvedValueOnce([{ ...first, jobId: 90 }]);
  applicationsForJobs.mockResolvedValueOnce([
    { ...first, id: 12, jobId: 912, state: "queued" },
  ]);
  fireEvent.click(screen.getByText("Save and continue (2)"));
  await screen.findByText(/question changed/);
  await screen.findByText("Application no longer available.");
  expect(screen.queryByText("View application")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(applicationsForJobs).toHaveBeenLastCalledWith({ jobIds: [11] });
  expect(screen.getByText(/1 changed while you reviewed/)).toBeTruthy();
  expect(document.querySelector('[data-answer-application="11"]')).toBeNull();
  expect(
    document.querySelector('[data-answer-application="12"]')?.textContent,
  ).toContain("#12");
  expect(triage).toHaveBeenCalledTimes(1);
});

it("keeps a failed save editable and removes only restored recipients after partial Undo", async () => {
  const { chat, run, triage } = conversations();
  const { rerender } = render(chat("retry"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  fireEvent.click(await screen.findByText("Select all"));
  fireEvent.change(roleRow("1/11").getByRole("textbox"), {
    target: { value: "Soon" },
  });
  triage.mockRejectedValueOnce(Error("offline"));
  fireEvent.click(screen.getByText("Save and continue (2)"));
  await screen.findByRole("alert");
  rerender(chat("different-chat"));
  rerender(chat("retry"));
  fireEvent.click(screen.getByText("Review 2 answers"));
  await screen.findByDisplayValue("Soon");
  expect(triage).toHaveBeenCalledTimes(1);
  triage.mockResolvedValueOnce({
    saved: ["1/11", "1/12"],
    changed: [],
    undoId: 72,
  });
  run.mockResolvedValueOnce([]);
  fireEvent.click(screen.getByText("Save and continue (2)"));
  await waitFor(() =>
    expect(screen.getAllByText("Queued for Apply")).toHaveLength(2),
  );
  triage.mockResolvedValueOnce({ changed: 1, skipped: 1 });
  run.mockResolvedValueOnce([first]);
  fireEvent.click(screen.getByText("Undo"));
  await screen.findByDisplayValue("Soon");
  expect(screen.queryByText("Undo")).toBeNull();
  expect(document.querySelector('[data-answer-application="11"]')).toBeNull();
  expect(document.querySelector('[data-answer-application="12"]')).toBeTruthy();
  expect(screen.getByRole("checkbox").getAttribute("aria-checked")).toBe(
    "false",
  );
  expect(triage).toHaveBeenCalledTimes(3);
});
