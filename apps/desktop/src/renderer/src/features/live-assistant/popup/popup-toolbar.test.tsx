// @vitest-environment jsdom
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { initialViewState } from "../state/apply-live-event";
import { QuickSettings } from "../session/quick-settings";
import { PopupToolbar } from "./popup-toolbar";

vi.mock("../state/live-store", () => ({ useLiveValue: () => undefined }));
const route = { ready: true, label: "Test", detail: null };
const view = initialViewState({
  settings: LiveAssistantSettingsSchema.parse({}),
  status: { answer: route, transcription: route, hotkeyConflicts: [] },
  session: {
    id: "1",
    status: "active",
    title: "Example",
    context: "",
    startedAt: "2026-12-14T10:00:00.000Z",
    endedAt: null,
    lineCount: 0,
    turnCount: 0,
  },
  lines: [],
  turns: [],
  suggestions: [],
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("popup and whole assistant hide separately, with End call only on the toolbar", async () => {
  const runAction = vi.fn().mockResolvedValue(undefined);
  const setPopupView = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("nestor", { liveAssistant: { runAction, setPopupView } });
  render(
    <PopupToolbar
      view={view}
      toolOnly={false}
      collapsed={false}
      appearance="normal"
      error={vi.fn()}
    />,
  );
  const first = screen.getAllByRole("button")[0]!;
  expect(first.getAttribute("aria-label")).toBe("Hide popup");
  fireEvent.click(first);
  expect(runAction).toHaveBeenLastCalledWith("toggle_popup");
  fireEvent.click(screen.getByRole("button", { name: "Quick settings" }));
  const panel = within(screen.getByRole("region", { name: "Quick settings" }));
  expect(panel.queryByRole("button", { name: "End call" })).toBeNull();
  const hide = panel.getByRole("button", { name: "Hide assistant" });
  expect(panel.getAllByRole("button")[0]).toBe(hide);
  expect(hide.textContent).toContain("Alt + Shift + V");
  fireEvent.click(hide);
  expect(runAction).toHaveBeenLastCalledWith("toggle_layer");
  await vi.waitFor(() =>
    expect(screen.queryByRole("region", { name: "Quick settings" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "End call" }));
  expect(setPopupView).toHaveBeenCalledWith({ toolbar: "end" });
});

test("main Quick settings omits End call and unavailable restore shortcuts", () => {
  const conflict = {
    action: "toggle_layer",
    accelerator: "Alt+Shift+V",
    reason: "in_use",
  } as const;
  render(
    <QuickSettings
      view={{
        ...view,
        status: { ...view.status, hotkeyConflicts: [conflict] },
      }}
    />,
  );
  expect(screen.getByRole("button", { name: "End call" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Quick settings" }));
  const dialog = screen.getByRole("dialog", { name: "Quick settings" });
  expect(within(dialog).queryByRole("button", { name: "End call" })).toBeNull();
  expect(
    within(dialog).getByRole("button", { name: "Hide assistant" }),
  ).toBeDefined();
  expect(dialog.textContent).not.toContain("Alt + Shift + V");
  expect(dialog.textContent).toContain("Reopen Nestor");
});

test("the popup retains a custom pause and saves a quick preset independently", () => {
  const updateSettings = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("nestor", { liveAssistant: { updateSettings } });
  const settings = LiveAssistantSettingsSchema.parse({
    questions: { waitForPauseMs: 675 },
  });
  render(
    <PopupToolbar
      view={{ ...view, settings }}
      toolOnly={false}
      collapsed={false}
      appearance="normal"
      error={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Quick settings" }));
  fireEvent.click(screen.getByText(/Meeting window & automation/));
  const pause = screen.getByLabelText<HTMLSelectElement>("Question pause");
  expect(pause.value).toBe("675");
  fireEvent.change(pause, { target: { value: "300" } });
  expect(updateSettings).toHaveBeenCalledWith({
    questions: { waitForPauseMs: 300 },
  });
});
