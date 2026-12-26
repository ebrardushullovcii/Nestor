import { z } from "zod";

/** What a hotkey (or a popup button) can do during a session. */
export const LiveHotkeyActionSchema = z.enum([
  "answer_now",
  "screenshot_and_answer",
  "toggle_pause",
  "toggle_popup",
  "toggle_layer",
  "send_suggestion",
  "dismiss_suggestion",
  "toggle_stealth",
  "add_screenshot",
  "send_chat",
  "scroll_up",
  "scroll_down",
]);
export type LiveHotkeyAction = z.infer<typeof LiveHotkeyActionSchema>;

/** An Electron accelerator such as `Alt+Shift+A`, or null for no hotkey. */
const AcceleratorSchema = z.string().trim().min(1).max(64).nullable();

export const HotkeySettingsSchema = z.object({
  answer_now: AcceleratorSchema.default("Alt+Shift+A"),
  screenshot_and_answer: AcceleratorSchema.default("Alt+Shift+S"),
  toggle_pause: AcceleratorSchema.default("Alt+Shift+P"),
  toggle_popup: AcceleratorSchema.default("Alt+Shift+H"),
  toggle_layer: AcceleratorSchema.default("Alt+Shift+V"),
  send_suggestion: AcceleratorSchema.default("Alt+Shift+Enter"),
  dismiss_suggestion: AcceleratorSchema.default("Alt+Shift+D"),
  toggle_stealth: AcceleratorSchema.default("Alt+Shift+K"),
  add_screenshot: AcceleratorSchema.default("Alt+Shift+X"),
  send_chat: AcceleratorSchema.default("Alt+Shift+Q"),
  scroll_up: AcceleratorSchema.default("Alt+Shift+Up"),
  scroll_down: AcceleratorSchema.default("Alt+Shift+Down"),
});
