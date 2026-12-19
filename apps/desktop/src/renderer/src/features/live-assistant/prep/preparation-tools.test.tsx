// @vitest-environment jsdom
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import {
  fireEvent,
  render,
  screen,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PreparationTools } from "./preparation-tools";
import { useCallWorkspace } from "../state/use-call-workspace";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function mount() {
  const story = {
    id: crypto.randomUUID(),
    title: "Cache",
    body: "I tested the failure path.",
  };
  const settings = LiveAssistantSettingsSchema.parse({
    interviewTools: { stories: [story] },
  });
  const route = { ready: true, label: "Ready", detail: null };
  const bridge = {
    listInterviews: vi.fn().mockResolvedValue([]),
    startSession: vi.fn(),
    practice: vi
      .fn()
      .mockResolvedValueOnce("Which path?")
      .mockRejectedValueOnce(new Error("Try again"))
      .mockResolvedValueOnce("Strong answer"),
    testAudio: vi.fn(),
    testModel: vi.fn().mockResolvedValue({ latencyMs: 50 }),
    readiness: vi.fn().mockResolvedValue({
      microphone: "denied",
      screen: "granted",
      shortcuts: ["Alt+A"],
    }),
  };
  vi.stubGlobal("nestor", {
    jobs: { onChange: () => () => {} },
    liveAssistant: bridge,
  });
  function Form() {
    const workspace = useCallWorkspace(null);
    return (
      <>
        <PreparationTools
          workspace={workspace}
          settings={settings}
          status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
        />
        <output>{workspace.draft.context}</output>
      </>
    );
  }
  render(<Form />);
  return bridge;
}
const click = (label: string) =>
  fireEvent.click(screen.getByRole("button", { name: label }));
test("readiness waits for a click and checks without opening capture or starting an interview", async () => {
  const bridge = mount();
  click("Readiness check");
  expect(bridge.readiness).not.toHaveBeenCalled();
  click("Run checks");
  await screen.findByText(/AI responded in 50 ms/);
  expect(screen.getByText(/Alt\+A/)).toBeDefined();
  expect(bridge.testAudio).not.toHaveBeenCalled();
  expect(bridge.startSession).not.toHaveBeenCalled();
});
test("library insertion requires a choice and cannot add duplicate examples", async () => {
  const bridge = mount();
  click("My examples");
  expect(document.querySelector("output")?.textContent).toBe("");
  click("Add to call");
  click("Add to call");
  await screen.findByText("Already included in this call.");
  expect(document.querySelector("output")?.textContent).toBe(
    "Cache — I tested the failure path.",
  );
  expect(bridge.practice).not.toHaveBeenCalled();
});
test("failed mock follow-up retains the reply, feedback submits it only once", async () => {
  const bridge = mount();
  click("Mock interview");
  click("Ask the first question");
  const reply = await screen.findByLabelText("Practice reply");
  fireEvent.change(reply, { target: { value: "Edge case" } });
  click("Next question");
  await screen.findByRole("alert");
  expect(screen.getByDisplayValue("Edge case")).toBeDefined();
  click("Finish and get feedback");
  await waitFor(() => expect(bridge.practice).toHaveBeenCalledTimes(3));
  expect(bridge.practice).toHaveBeenLastCalledWith(
    expect.objectContaining({
      finish: true,
      history: [{ prompt: "Which path?", reply: "Edge case" }],
    }),
  );
  expect(bridge.startSession).not.toHaveBeenCalled();
});
