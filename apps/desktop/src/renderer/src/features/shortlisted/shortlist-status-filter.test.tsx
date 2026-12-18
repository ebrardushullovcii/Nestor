// @vitest-environment jsdom
import type { ShortlistedPage } from "@nestor/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ShortlistStatusFilter } from "./shortlist-status-filter";

afterEach(cleanup);

type Counts = ShortlistedPage["statusCounts"];

function show(counts: Counts) {
  const onChange = vi.fn();
  const ui = (next: Counts) => (
    <ShortlistStatusFilter counts={next} onChange={onChange} value={undefined} />
  );
  const view = render(ui(counts));
  return {
    onChange,
    picker: () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Filter by status" }),
    update: (next: Counts) => view.rerender(ui(next)),
  };
}

const labels = (picker: HTMLSelectElement) =>
  [...picker.options].map((option) => option.textContent);

it("keeps the open list's counts still while background work changes them, then catches up when it closes", () => {
  const { picker, update } = show({ writing: 7, needs_you: 2 });
  expect(labels(picker())).toEqual(["All statuses", "Needs you (2)", "Writing (7)"]);

  // Opening the native popup: its options must not be rewritten under it.
  fireEvent.pointerDown(picker());
  fireEvent.focus(picker());
  update({ writing: 6, needs_you: 2, ready: 1 });
  expect(labels(picker())).toEqual(["All statuses", "Needs you (2)", "Writing (7)"]);
  update({ writing: 5, ready: 2 });
  expect(labels(picker())).toEqual(["All statuses", "Needs you (2)", "Writing (7)"]);

  // Closed by leaving it: the live counts arrive at once.
  fireEvent.blur(picker());
  expect(labels(picker())).toEqual(["All statuses", "Ready to send (2)", "Writing (5)"]);
});

it("releases the held counts when a status is chosen or the popup is dismissed by key", () => {
  const { picker, update, onChange } = show({ writing: 7 });
  fireEvent.keyDown(picker(), { key: "ArrowDown" });
  update({ writing: 3 });
  expect(within(picker()).getByText("Writing (7)")).toBeTruthy();
  fireEvent.change(picker(), { target: { value: "writing" } });
  expect(onChange).toHaveBeenCalledWith("writing");
  expect(within(picker()).getByText("Writing (3)")).toBeTruthy();

  fireEvent.keyDown(picker(), { key: " " });
  update({ writing: 2 });
  expect(within(picker()).getByText("Writing (3)")).toBeTruthy();
  fireEvent.keyDown(picker(), { key: "Escape" });
  expect(within(picker()).getByText("Writing (2)")).toBeTruthy();
});
