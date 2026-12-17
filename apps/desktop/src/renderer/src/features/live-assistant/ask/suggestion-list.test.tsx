// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { SuggestionList } from "./suggestion-list";
import { CopyMessage } from "./copy-message";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("compact question controls keep accessible names, focus hints and edited text", async () => {
  const sendSuggestion = vi
      .fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue(undefined),
    dismissSuggestion = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("nestor", {
    liveAssistant: { sendSuggestion, dismissSuggestion },
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const suggested = {
    id: "s",
    text: "What is a queue?",
    heardAt: new Date().toISOString(),
  };
  render(<SuggestionList suggestions={[suggested]} />);
  const button = (name: string) => screen.getByRole("button", { name });
  expect(button("Send suggestion").textContent).toBe("");
  const edit = button("Edit suggestion");
  expect(edit.textContent).toBe("");
  fireEvent.focus(edit);
  expect((await screen.findByRole("tooltip")).textContent).toBe(
    "Edit suggestion",
  );
  fireEvent.click(edit);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Why use a queue?" },
  });
  fireEvent.click(button("Send edited"));
  expect(sendSuggestion).toHaveBeenCalledWith({
    id: "s",
    question: "Why use a queue?",
  });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not send",
  );
  expect(screen.getByDisplayValue("Why use a queue?")).toBeDefined();
  fireEvent.click(button("Send edited"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Send suggestion" }),
  );
  expect(sendSuggestion).toHaveBeenLastCalledWith({ id: "s" });
  fireEvent.click(button("Dismiss suggestion"));
  expect(dismissSuggestion).toHaveBeenCalledWith("s");
});
test("copy is per message and reports success and clipboard failures separately", async () => {
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("Denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(
    <>
      <CopyMessage text="First?" kind="question" />
      <CopyMessage text="Second." kind="reply" />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy question" }));
  expect(await screen.findByText("Copied")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
  expect(await screen.findByText("Copy failed")).toBeDefined();
  expect(writeText.mock.calls).toEqual([["First?"], ["Second."]]);
});

test("only the newest suggestion advertises its send and dismiss hotkeys", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const suggestions = ["first", "second"].map((id) => ({
    id,
    text: id,
    heardAt: new Date().toISOString(),
  }));
  render(
    <SuggestionList
      suggestions={suggestions}
      sendShortcut="Alt+Shift+Enter"
      dismissShortcut="Ctrl+D"
    />,
  );
  const [first, second] = screen.getAllByRole("button", {
    name: "Send suggestion",
  });
  const dismiss = screen.getAllByRole("button", { name: "Dismiss suggestion" });
  expect(dismiss.map((item) => item.title)).toEqual([
    "Dismiss suggestion · Ctrl + D",
    "Dismiss suggestion",
  ]);
  fireEvent.focus(first!);
  expect((await screen.findByRole("tooltip")).textContent).toBe(
    "Send suggestion · Alt + Shift + Enter",
  );
  fireEvent.blur(first!);
  fireEvent.focus(second!);
  expect((await screen.findByRole("tooltip")).textContent).toBe(
    "Send suggestion",
  );
});

test("a continuation keeps my edited draft and offers the latest wording", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const suggestion = { id: "same", text: "Design a queue?", heardAt: "now" };
  const { rerender } = render(<SuggestionList suggestions={[suggestion]} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit suggestion" }));
  const edit = screen.getByRole("textbox");
  if (!(edit instanceof HTMLTextAreaElement))
    throw new Error("Missing draft editor");
  fireEvent.change(edit, { target: { value: "My own draft" } });
  const text = "Design a queue? With durability.";
  rerender(
    <SuggestionList suggestions={[{ ...suggestion, text, continued: true }]} />,
  );
  expect(edit.value).toBe("My own draft");
  fireEvent.click(screen.getByRole("button", { name: "Use latest wording" }));
  expect(edit.value).toBe(text);
});
