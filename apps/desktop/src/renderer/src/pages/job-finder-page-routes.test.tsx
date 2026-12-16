// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  LaunchContext,
} from "@nestor/contracts";
import { resetGuidedSetupAutoOpenForTests } from "@renderer/features/job-finder/components/profile/setup/guided-setup-auto-open";
import { JobFinderKeptRoutesOutlet } from "./job-finder-kept-routes";
import {
  JobFinderHomeRoute,
} from "./job-finder-page-routes";

const launch = vi.hoisted(() => ({
  context: null as LaunchContext | null,
}));
vi.mock("@renderer/features/job-finder/lib/launch-reads", () => ({
  useLaunchReads: () => ({ context: launch.context }),
}));
vi.mock("@renderer/features/home/home-screen", () => ({
  HomeScreen: () => <p>Home</p>,
}));

afterEach(cleanup);

function renderHome(context: LaunchContext) {
  launch.context = context;
  render(
    <MemoryRouter initialEntries={["/job-finder"]}>
      <Routes>
        <Route path="/job-finder" element={<JobFinderHomeRoute />} />
        <Route path="/job-finder/profile/setup" element={<p>Setup</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

// The redirect is spent once taken, so the case that never redirects runs first.
describe("JobFinderHomeRoute", () => {
  it("stays on Home when the launch read could not read setup", () => {
    renderHome({
      workspace: "unreadable",
      settings: null,
      profileSetupState: null,
    });
    expect(screen.getByText("Home")).toBeTruthy();
  });

  it("opens guided setup on a first launch", () => {
    renderHome({ workspace: "none", settings: null, profileSetupState: null });
    expect(screen.getByText("Setup")).toBeTruthy();
  });

  it("renders Home (not a blank kept frame) when returning from guided setup after the first-launch redirect", async () => {
    resetGuidedSetupAutoOpenForTests();
    launch.context = {
      workspace: "none",
      settings: null,
      profileSetupState: null,
    };
    const originalResizeObserver = globalThis.ResizeObserver;
    class NoopResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver =
      NoopResizeObserver as unknown as typeof ResizeObserver;
    try {
      render(
        <MemoryRouter initialEntries={["/job-finder/home"]}>
          <Link to="/job-finder/home">Go Home</Link>
          <Routes>
            <Route
              path="/job-finder"
              element={
                <JobFinderKeptRoutesOutlet
                  context={{}}
                  fallback={<p>Loading</p>}
                  readyMarker={null}
                />
              }
            >
              <Route path="home" element={<JobFinderHomeRoute />} />
              <Route path="profile/setup" element={<p>Setup</p>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      expect(await screen.findByText("Setup")).toBeTruthy();
      expect(screen.queryByText("Home")).toBeNull();

      fireEvent.click(screen.getByText("Go Home"));
      expect(await screen.findByText("Home")).toBeTruthy();
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});


/**
 * "Check whether this step is done" is gated on the pending browser-step
 * request for the selected application, and the same request supplies the
 * in-place "Checking…" / "still blocked" text. The command it sends used to
 * run a second, run-scoped lookup and `return` silently when that matched
 * nothing, so a request left over from an earlier run for the same job left
 * the control enabled while pressing it did nothing at all. Gate, status, and
 * command now read one request.
 */
