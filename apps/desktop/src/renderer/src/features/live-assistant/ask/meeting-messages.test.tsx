// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MeetingMessages } from "./meeting-messages";
const chat = vi.hoisted(() => [{ author: "Ana", text: "Which file?" }]);
vi.mock("../state/live-store", () => ({ useLiveValue: () => chat }));
afterEach(cleanup);
test("meeting messages wait for selection, append to the draft and never submit the form", () => {
  const edit = vi.fn(),
    submit = vi.fn();
  const form = (draft: string) => (
    <form onSubmit={submit}>
      <MeetingMessages draft={draft} edit={edit} />
    </form>
  );
  const { rerender } = render(form("Question"));
  fireEvent.click(screen.getByText("Meeting chat · Add to draft"));
  expect(edit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Ana — Which file?"));
  expect(edit).toHaveBeenCalledWith("Question\nAna — Which file?");
  rerender(form("a".repeat(16000)));
  fireEvent.click(screen.getByText("Ana — Which file?"));
  expect(edit).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});
