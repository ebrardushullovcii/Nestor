// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { NeedsYouWorkbenchScreen } from "./needs-you-workbench-screen";
import type { useTriage } from "./use-triage";

type Workbench = ReturnType<typeof useTriage>;

function workbench(error: string | null): Workbench {
  return {
    triage: null,
    setTriage: () => undefined,
    progress: [],
    error,
    refresh: () => Promise.resolve(),
  } as Workbench;
}

function renderScreen(value: Workbench) {
  return render(
    <MemoryRouter>
      <NeedsYouWorkbenchScreen
        applicationCount={null}
        byApplication={false}
        followUp={{
          recipients: [],
          setRecipients: () => undefined,
          dismiss: () => undefined,
        }}
        onView={() => undefined}
        workbench={value}
      />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(window, {
    nestor: {
      needsYou: { aiAccount: { list: () => new Promise(() => undefined) } },
      jobs: { onChange: () => () => undefined },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("lays out the workbench on the first frame while its read runs", () => {
  renderScreen(workbench(null));
  // No timer has run: the body is never empty under the header.
  const skeleton = document.querySelector("[data-needs-workbench-skeleton]");
  expect(skeleton?.getAttribute("aria-busy")).toBe("true");
  expect(skeleton?.querySelectorAll(".skeleton").length).toBeGreaterThan(4);
  expect(screen.getByRole("status").textContent).toBe(
    "Loading what needs you…",
  );
  expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
});

it("shows a failed first read as an error, not a placeholder", () => {
  renderScreen(workbench("Store busy"));
  expect(document.querySelector("[data-needs-workbench-skeleton]")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Store busy");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});
