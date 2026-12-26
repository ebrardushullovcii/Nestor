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
  "toggle_typing",
  "ask_shorter",
  "ask_detail",
  "ask_code",
  "ask_simpler",
]);
export type LiveHotkeyAction = z.infer<typeof LiveHotkeyActionSchema>;

/** An Electron accelerator such as `Alt+Shift+A`, or null for no hotkey. */
const AcceleratorSchema = z.string().trim().min(1).max(64).nullable();

export const LiveHotkeySettingsSchema = z.object({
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
  toggle_typing: AcceleratorSchema.default("Alt+Shift+T"),
  ask_shorter: AcceleratorSchema.default("Alt+Shift+1"),
  ask_detail: AcceleratorSchema.default("Alt+Shift+2"),
  ask_code: AcceleratorSchema.default("Alt+Shift+3"),
  ask_simpler: AcceleratorSchema.default("Alt+Shift+4"),
});

export type LiveChatKey = "send" | "up" | "down";

/** What shortcuts tell the window with the chat box. */
export type LiveChatEvent =
  /**
   * Send its chat box, or scroll its answers. `text` goes after what the chat
   * box holds, and is sent with it.
   */
  | {
      readonly type: "chat-key";
      readonly key: LiveChatKey;
      readonly text?: string;
    }
  /** Typing to Nestor from the meeting: what was typed since it began, not in the chat box yet. */
  | { readonly type: "typing"; readonly on: boolean; readonly text: string };

/** What a window with the chat box keeps of them. */
export interface LiveChatState {
  /** The last chat shortcut pressed for this window; a new object each time. */
  readonly chatKey?: Extract<LiveChatEvent, { type: "chat-key" }>;
  /** Typing to Nestor from the meeting, and what came since it began. */
  readonly typing?: Extract<LiveChatEvent, { type: "typing" }>;
}
