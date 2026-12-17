// @vitest-environment jsdom
import type { LiveSuggestion } from "@nestor/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AnswerChat } from "./popup-chat";

const view = {
  captions: {},
  turns: [],
  settings: { hotkeys: {} },
  status: { hotkeyConflicts: [] },
  suggestions: [] as LiveSuggestion[],
  questionPreview: "",
};
vi.mock("../state/live-store", () => ({
  useLiveValue: (select: (state: typeof view) => unknown) => select(view),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a newer suggestion preserves the pending edit and sends it with its original ID", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const sendSuggestion = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("nestor", { liveAssistant: { sendSuggestion } });
  const first = {
    id: "1",
    text: "Which queue?",
    heardAt: new Date().toISOString(),
  };
  view.suggestions = [first];
  const chat = render(<AnswerChat compact />);
  fireEvent.click(screen.getByRole("button", { name: "Edit suggestion" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Edit suggestion" }), {
    target: { value: "Why use a queue?" },
  });
  view.suggestions = [{ ...first, id: "2", text: "Which database?" }, first];
  chat.rerender(<AnswerChat compact />);
  expect(screen.getByText("Which database?")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Send edited" }));
  expect(sendSuggestion).toHaveBeenCalledWith({
    id: "1",
    question: "Why use a queue?",
  });
});
