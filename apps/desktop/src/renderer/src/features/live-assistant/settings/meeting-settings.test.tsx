// @vitest-environment jsdom
import { LIVE_TAB_AUDIO, LiveAssistantSettingsSchema } from "@nestor/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CallApplications, Microphones } from "./audio-devices";
import { QuestionSettings } from "./question-settings";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("discovery, speaker labels and fallbacks are separate choices; a fallback turns names on", () => {
  const settings = LiveAssistantSettingsSchema.parse({});
  const save = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(
    <QuestionSettings settings={settings} save={save} />,
  );
  const get = (name: string) => screen.getByRole("switch", { name });
  expect(get("Suggest meeting sources").getAttribute("aria-checked")).toBe(
    "false",
  );
  expect(get("Show speaker names").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(get("Caption names"));
  expect(save).toHaveBeenLastCalledWith({
    questions: { captionNames: true, speakerNames: true },
  });
  fireEvent.click(get("Show speaker names"));
  expect(save).toHaveBeenLastCalledWith({ questions: { speakerNames: true } });
  rerender(
    <QuestionSettings
      settings={LiveAssistantSettingsSchema.parse({
        questions: { speakerNames: true },
      })}
      save={save}
    />,
  );
  for (const [name, key] of [
    ["Suggest meeting sources", "discoverMeetings"],
    ["Separate overlapping voices", "recoverOverlap"],
    ["Caption names", "captionNames"],
    ["Active tile border", "visualSpeaker"],
  ] as const) {
    expect(get(name).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(get(name));
    expect(save).toHaveBeenLastCalledWith({ questions: { [key]: true } });
  }
});
test("a suggested audio app needs a click and only saves the app identity", async () => {
  const settings = LiveAssistantSettingsSchema.parse({});
  const save = vi.fn().mockResolvedValue(undefined);
  const listAudioApplications = vi
    .fn()
    .mockResolvedValue([
      { id: "org.example", label: "Browser", suggestedFor: "Meet" },
    ]);
  vi.stubGlobal("nestor", { liveAssistant: { listAudioApplications } });
  render(<CallApplications capture={settings.capture} save={save} />);
  const button = await screen.findByRole("button", {
    name: "Meet detected · Use Browser audio",
  });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(save).toHaveBeenCalledWith({
    capture: { application: { id: "org.example", label: "Browser" } },
  });
});

test("local share history and paid readiness checks are separate opt-ins", () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const field = (questions: Record<string, unknown>) => (
    <QuestionSettings
      settings={LiveAssistantSettingsSchema.parse({ questions })}
      save={save}
    />
  );
  const { rerender } = render(field({}));
  const toggle = (name: string) => screen.getByRole("switch", { name });
  expect(screen.queryByText("Follow shared content")).toBeNull();
  rerender(field({ visuals: "suggest" }));
  expect(toggle("Follow shared content").getAttribute("aria-checked")).toBe(
    "false",
  );
  fireEvent.click(toggle("Follow shared content"));
  expect(save).toHaveBeenLastCalledWith({ questions: { followShare: true } });
  expect(screen.queryByText("Check readiness with AI")).toBeNull();
  rerender(field({ visuals: "automatic", followShare: true }));
  expect(toggle("Check readiness with AI").getAttribute("aria-checked")).toBe(
    "false",
  );
  fireEvent.click(toggle("Check readiness with AI"));
  expect(save).toHaveBeenLastCalledWith({ questions: { checkViews: true } });
});

test("meeting tab audio is a call source only, even without native application capture", () => {
  const settings = LiveAssistantSettingsSchema.parse({});
  const save = vi.fn();
  vi.stubGlobal("nestor", {
    liveAssistant: { listAudioApplications: vi.fn().mockResolvedValue(null) },
  });
  const { container } = render(
    <form>
      <Microphones capture={settings.capture} save={save} />
      <CallApplications capture={settings.capture} save={save} />
    </form>,
  );
  // Radix mirrors its choices to native form controls.
  const [mic, call] = container.querySelectorAll("select");
  const tab = 'option[value="' + LIVE_TAB_AUDIO.id + '"]';
  expect(mic?.querySelector(tab)).toBeNull();
  expect(mic?.textContent).toContain("System default");
  expect(call?.querySelector(tab)?.textContent).toBe(LIVE_TAB_AUDIO.label);
  expect(save).not.toHaveBeenCalled();
});
