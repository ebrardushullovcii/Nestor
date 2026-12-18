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

test("development CLI includes a separate image check", async () => {
  const testModel = vi
    .fn()
    .mockResolvedValue({ latencyMs: 10, firstTextMs: 5 });
  vi.stubGlobal("nestor", { liveAssistant: { testModel } });
  const route = { ready: true, label: "Local CLI · Codex CLI", detail: null };
  render(
    <SettingsScreen
      active={false}
      section="model"
      select={() => {}}
      settings={LiveAssistantSettingsSchema.parse({})}
      status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Test image support" }));
  expect(testModel).toHaveBeenCalledWith("vision");
  await screen.findByText(/Image read correctly/);
});

test("background context is opt-in independently of meeting notes", async () => {
  const settings = LiveAssistantSettingsSchema.parse({ autoSummary: true });
  const updateSettings = vi
    .fn()
    .mockResolvedValue({ ...settings, autoCompact: true });
  vi.stubGlobal("nestor", { liveAssistant: { updateSettings } });
  const route = { ready: true, label: "Test", detail: null };
  render(
    <SettingsScreen
      active
      section="automation"
      select={() => {}}
      settings={settings}
      status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
    />,
  );
  const toggle = screen.getByRole("switch", {
    name: "Summarize older context during calls",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await screen.findByText("Saved");
  expect(updateSettings).toHaveBeenCalledWith({ autoCompact: true });
});

test("compaction has its own connection test and can return to Chat independently", async () => {
  const settings = LiveAssistantSettingsSchema.parse({
    answer: { compaction: { model: "small" }, summary: { model: "deep" } },
  });
  const testModel = vi
    .fn()
    .mockResolvedValue({ latencyMs: 12, firstTextMs: null });
  const updateSettings = vi.fn().mockResolvedValue(settings);
  vi.stubGlobal("nestor", { liveAssistant: { testModel, updateSettings } });
  const route = { ready: true, label: "Test", detail: null };
  render(
    <SettingsScreen
      active={false}
      section="model"
      select={() => {}}
      settings={settings}
      status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Compaction" }));
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  await screen.findByText(/Connected/);
  expect(testModel).toHaveBeenCalledWith("compaction");
  fireEvent.click(screen.getByRole("switch", { name: "Use chat model" }));
  await screen.findByText("Saved");
  expect(updateSettings).toHaveBeenCalledWith({ answer: { compaction: null } });
  fireEvent.click(screen.getByRole("button", { name: "Post-call" }));
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  await screen.findByText(/Connected/);
  expect(testModel).toHaveBeenLastCalledWith("summary");
});

test("popup opacity commits on release and idle dimming is opt-in", async () => {
  const settings = LiveAssistantSettingsSchema.parse({});
  const updateSettings = vi.fn().mockResolvedValue(settings);
  vi.stubGlobal("nestor", { liveAssistant: { updateSettings } });
  const route = { ready: true, label: "Test", detail: null };
  render(
    <SettingsScreen
      active
      section="popup"
      select={() => {}}
      settings={settings}
      status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
    />,
  );
  const slider = screen.getByRole<HTMLInputElement>("slider", {
    name: "Dimmed opacity",
  });
  expect(slider.value).toBe("42");
  fireEvent.change(slider, { target: { value: "55" } });
  fireEvent.change(slider, { target: { value: "64" } });
  expect(updateSettings).not.toHaveBeenCalled();
  fireEvent.pointerUp(slider);
  expect(updateSettings).toHaveBeenCalledWith({ popup: { dimOpacity: 64 } });
  await screen.findByText("Saved");
  fireEvent.change(slider, { target: { value: "72" } });
  fireEvent.keyUp(slider, { key: "ArrowRight" });
  expect(updateSettings).toHaveBeenLastCalledWith({
    popup: { dimOpacity: 72 },
  });
  const idle = screen.getByRole("switch", {
    name: "Dim after 10 seconds of inactivity",
  });
  expect(idle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(idle);
  expect(updateSettings).toHaveBeenLastCalledWith({ popup: { autoDim: true } });
  await screen.findByText("Saved");
});

test.each([
  ["MacIntel", "Option+Shift+Return", "⌘ + ⇧ + K", "Cmd+Shift+K"],
  ["Win32", "Alt+Shift+Enter", "Win + Shift + K", "Super+Shift+K"],
])(
  "shortcut fields on %s show local names and save the edited action only",
  async (platform, shown, input, expected) => {
    vi.stubGlobal("navigator", { platform, userAgent: "" });
    const settings = LiveAssistantSettingsSchema.parse({});
    const updateSettings = vi.fn().mockResolvedValue(settings);
    vi.stubGlobal("nestor", { liveAssistant: { updateSettings } });
    const route = { ready: true, label: "Test", detail: null };
    render(
      <SettingsScreen
        active
        section="shortcuts"
        select={() => {}}
        settings={settings}
        status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
      />,
    );
    const field = screen.getByLabelText<HTMLInputElement>(
      "Send the newest suggestion",
    );
    expect(field.value).toBe(shown);
    fireEvent.blur(field);
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: input } });
    fireEvent.blur(field);
    await screen.findByText("Saved");
    expect(updateSettings).toHaveBeenCalledWith({
      hotkeys: { send_suggestion: expected },
    });
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    await screen.findByText("Saved");
    expect(updateSettings).toHaveBeenLastCalledWith({
      hotkeys: { send_suggestion: null },
    });
  },
);

test("interview and general microphone context can be set independently", async () => {
  const settings = LiveAssistantSettingsSchema.parse({});
  const updateSettings = vi.fn().mockResolvedValue(settings);
  vi.stubGlobal("nestor", { liveAssistant: { updateSettings } });
  const route = { ready: true, label: "Local CLI · Codex CLI", detail: null };
  render(
    <SettingsScreen
      active
      section="model"
      select={() => {}}
      settings={settings}
      status={{ answer: route, transcription: route, hotkeyConflicts: [] }}
    />,
  );
  const interviews = screen.getByRole("switch", { name: "Interviews" });
  expect(interviews.getAttribute("aria-checked")).toBe("false");
  expect(
    screen
      .getByRole("switch", { name: "General calls" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(interviews);
  await screen.findByText("Saved");
  expect(updateSettings).toHaveBeenCalledWith({
    speechContext: { interviews: true },
  });
});

test("each section opens on its basics and says what is on under Advanced", () => {
  const settings = LiveAssistantSettingsSchema.parse({
    questions: { discoverMeetings: true, captionNames: true },
  });
  vi.stubGlobal("nestor", { liveAssistant: {} });
  const route = { ready: true, label: "Test", detail: null };
  const props = {
    active: false,
    select: () => {},
    settings,
    status: { answer: route, transcription: route, hotkeyConflicts: [] },
  };
  const { rerender } = render(
    <SettingsScreen {...props} section="questions" />,
  );
  const advanced = screen.getByText("Advanced").closest("details");
  expect(advanced?.open).toBe(false);
  expect(advanced?.textContent).toContain("2 on");
  expect(
    screen.getByRole("heading", { name: /^Smart questions/ }).textContent,
  ).toContain("AI requests");
  expect(
    screen.getByRole("heading", { name: /^Separate overlapping voices/ })
      .textContent,
  ).toContain("20 MB download");

  // A link to an advanced automation opens the fold so the switch is visible.
  rerender(
    <SettingsScreen {...props} section="automation" focus="autoCompare" />,
  );
  expect(screen.getByText("Advanced").closest("details")?.open).toBe(true);
});
