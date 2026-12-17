// @vitest-environment jsdom
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import { createMemoryRouter, RouterProvider, Link } from "react-router-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { initialViewState } from "../state/apply-live-event";
import { CallLeaveGuard } from "./call-leave-guard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("leaving active capture waits for a confirmed pause and stays put on failure", async () => {
  // React Router uses the jsdom signal, which Node's Request cannot accept.
  vi.stubGlobal(
    "Request",
    class NavigationRequest {
      method = "GET";
      signal: AbortSignal;
      constructor(
        readonly url: string,
        init: RequestInit,
      ) {
        this.signal = init.signal!;
      }
    },
  );
  const pauseForSwitch = vi
    .fn()
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValue(undefined);
  vi.stubGlobal("nestor", { liveAssistant: { pauseForSwitch } });
  const route = { ready: true, label: "Local", detail: null };
  const view = initialViewState({
    settings: LiveAssistantSettingsSchema.parse({}),
    status: { transcription: route, answer: route, hotkeyConflicts: [] },
    session: {
      id: "call",
      title: "Test",
      context: "",
      startedAt: "",
      endedAt: null,
      status: "active",
      lineCount: 0,
      turnCount: 0,
    },
    lines: [],
    turns: [],
    suggestions: [],
  });
  const router = createMemoryRouter([
    {
      path: "/",
      element: (
        <>
          <CallLeaveGuard view={view} />
          <Link to="/jobs">Switch</Link>
        </>
      ),
    },
    { path: "/jobs", element: <p>Job Finder</p> },
  ]);
  render(<RouterProvider router={router} />);
  fireEvent.click(screen.getByText("Switch"));
  fireEvent.click(await screen.findByText("Stay on call"));
  expect(pauseForSwitch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Switch"));
  fireEvent.click(await screen.findByText("Pause and switch"));
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(router.state.location.pathname).toBe("/");
  fireEvent.click(screen.getByText("Pause and switch"));
  expect(await screen.findByText("Job Finder")).toBeDefined();
  expect(pauseForSwitch).toHaveBeenCalledWith("call");
});
