// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { FormSectionsSkeleton, RouteSkeleton } from "./route-skeleton";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("paints Profile's form sections on the first frame, under its header", () => {
  render(<RouteSkeleton pathname="/job-finder/profile" title="Profile" />);
  // No timer has run: the header never stands over an empty page.
  const body = document.querySelector('[data-route-skeleton-panes="1"]');
  expect(body?.querySelectorAll(".skeleton").length).toBeGreaterThan(10);
  expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
  expect(screen.getByRole("heading", { name: "Profile" })).toBeTruthy();
});

it("paints the form sections a loaded screen falls back to at once", () => {
  render(<FormSectionsSkeleton tabs={6} />);
  const body = document.querySelector("[data-route-skeleton]");
  expect(body?.getAttribute("aria-hidden")).toBe("true");
  expect(body?.querySelectorAll(".skeleton").length).toBeGreaterThan(10);
});
