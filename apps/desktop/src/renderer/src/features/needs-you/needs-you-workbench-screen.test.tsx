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
    checkingProgress: false,
    refreshAfterAnswer: () => Promise.resolve(),
  };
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

it("counts a job site setup step once and links straight to that site's card", async () => {
  vi.useRealTimers();
  const { fireEvent, waitFor } = await import("@testing-library/react");
  const { Route, Routes, useLocation } = await import("react-router-dom");
  const run = vi.fn((name: string) =>
    Promise.resolve(
      name === "needs_you_counts"
        ? {
            question: 0,
            sign_in: 0,
            captcha: 0,
            mfa: 0,
            other: 0,
            saved: 0,
            cards: 0,
            blocked: 0,
            siteProfileSteps: [
              {
                siteId: 42,
                label: "Board B",
                kind: "sign_in",
                instruction: "Sign in with the code the site emailed you.",
                reportedAt: "2026-12-14T09:05:00.000Z",
              },
            ],
          }
        : null,
    ),
  );
  Object.assign(window, {
    nestor: {
      needsYou: {
        run,
        aiAccount: { list: () => Promise.resolve([]) },
      },
      jobs: { onChange: () => () => undefined },
    },
  });
  function Where() {
    const location = useLocation();
    return <p data-testid="where">{location.pathname + location.search}</p>;
  }
  render(
    <MemoryRouter initialEntries={["/job-finder/needs-you"]}>
      <Routes>
        <Route
          path="/job-finder/needs-you"
          element={
            <NeedsYouWorkbenchScreen
              applicationCount={0}
              byApplication={false}
              followUp={{
                recipients: [],
                setRecipients: () => undefined,
                dismiss: () => undefined,
              }}
              onView={() => undefined}
              workbench={
                {
                  triage: {
                    answerOnce: [],
                    onPage: [],
                    writeUpload: [],
                    parked: [],
                    total: 0,
                  },
                  setTriage: () => undefined,
                  progress: [],
                  error: null,
                  refresh: () => Promise.resolve(),
                } as unknown as Workbench
              }
            />
          }
        />
        <Route path="/job-finder/profile" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Workbench 1" })).toBeTruthy(),
  );
  expect(screen.getByRole("button", { name: "All items 1" })).toBeTruthy();
  // Holds up no application, and no "Nothing needs you" beside it.
  expect(document.body.textContent).toContain("1 waiting for you");
  expect(document.body.textContent).not.toContain("holding up");
  expect(document.body.textContent).not.toContain("Nothing needs you");
  expect(document.body.textContent).toContain(
    "Sign in with the code the site emailed you.",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Open Board B in Job sites" }),
  );
  expect(screen.getByTestId("where").textContent).toBe(
    "/job-finder/profile?section=sources&site=42",
  );
});
