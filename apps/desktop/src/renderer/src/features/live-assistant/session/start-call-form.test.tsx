// @vitest-environment jsdom
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useCallWorkspace } from "../state/use-call-workspace";
import { StartCallForm } from "./start-call-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("job selection, captions and summaries stay optional and do not start capture", async () => {
  const job = { id: 12, company: "Example", title: "Designer" };
  const bridge = {
    listInterviews: vi.fn().mockResolvedValue([]),
    listAudioApplications: vi.fn().mockResolvedValue(null),
    prepare: vi.fn().mockResolvedValue(undefined),
    searchJobs: vi.fn().mockResolvedValue({ rows: [job], nextCursor: null }),
    startSession: vi.fn().mockResolvedValue({}),
    updateSettings: vi.fn().mockResolvedValue({}),
    enableStreaming: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal("nestor", {
    jobs: { onChange: () => () => {} },
    liveAssistant: bridge,
  });
  const route = { ready: true, label: "Local", detail: null };
  function Setup() {
    return (
      <StartCallForm
        workspace={useCallWorkspace(null)}
        configure={vi.fn()}
        settings={LiveAssistantSettingsSchema.parse({})}
        status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
      />
    );
  }
  render(<Setup />);
  fireEvent.change(screen.getByLabelText("Call name"), {
    target: { value: "Planning" },
  });
  fireEvent.click(screen.getByText("Continue to Audio"));
  expect(screen.getByRole("switch", { name: "Your microphone" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Use FastConformer" }));
  expect(bridge.enableStreaming).toHaveBeenCalledWith("fastconformer");
  fireEvent.click(screen.getByText("Continue to Answers"));
  expect(
    screen.queryByRole("switch", { name: "Summarize after each call" }),
  ).toBeNull();
  fireEvent.click(screen.getByText("Details"));
  fireEvent.click(screen.getByText("Link a Job Finder job"));
  fireEvent.click(await screen.findByText("Example · Designer"));
  fireEvent.click(screen.getByText(/Live answer context/));
  expect(
    screen
      .getByRole("switch", { name: /base résumé/ })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(bridge.prepare).toHaveBeenCalledWith({
    action: "select",
    jobId: 12,
    interview: "general",
  });
  expect(bridge.startSession).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("switch", { name: "Previous interview summaries" }),
  );
  fireEvent.click(screen.getByRole("switch", { name: "Job posting" }));
  fireEvent.click(screen.getByText("Agree and start call"));
  await waitFor(() =>
    expect(bridge.startSession).toHaveBeenCalledWith({
      title: "Planning",
      context: "",
      jobId: 12,
      interview: "general",
      includeResume: false,
      includePosting: false,
      includePrep: false,
      includeSummaries: true,
    }),
  );
});
