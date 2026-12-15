// @vitest-environment jsdom
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { SettingsScreen } from "./settings-screen";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a rejected pause value cannot look saved when another setting succeeds", async () => {
  const settings = LiveAssistantSettingsSchema.parse({});
  const updateSettings = vi
    .fn()
    .mockRejectedValueOnce(new Error("Invalid pause"))
    .mockResolvedValueOnce(settings);
  vi.stubGlobal("nestor", { liveAssistant: { updateSettings } });
  const route = { ready: true, label: "Test", detail: null };
  render(
    <SettingsScreen
      active={false}
      section="questions"
      select={() => {}}
      settings={settings}
      status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
    />,
  );
  const pause = screen.getByLabelText<HTMLInputElement>(
    "Pause before sending or suggesting (ms)",
  );
  fireEvent.change(pause, { target: { value: "0" } });
  fireEvent.blur(pause);
  await screen.findByRole("alert");
  const limit = screen.getByLabelText("Suggestions to keep");
  fireEvent.change(limit, { target: { value: "4" } });
  fireEvent.blur(limit);
  await screen.findByText("Saved");
  expect(pause.value).toBe(String(settings.questions.waitForPauseMs));
});
