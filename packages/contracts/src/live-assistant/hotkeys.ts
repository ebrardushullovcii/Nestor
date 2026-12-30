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
  "toggle_shortcuts",
  "quit_app",
  "move_popup",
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
  // Last, so a key someone already gave another action stays with that one.
  toggle_shortcuts: AcceleratorSchema.default("Alt+Shift+L"),
  quit_app: AcceleratorSchema.default("Alt+Shift+E"),
  move_popup: AcceleratorSchema.default("Alt+Shift+M"),
});

export type LiveChatKey = "send" | "up" | "down";

/** What shortcuts tell the window with the chat box. */
export type LiveChatEvent =
  /**
   * Send its chat box, or scroll its answers. `text` goes after what the chat
   * box holds, and is sent with it; `alone`, without it.
   */
  | {
      readonly type: "chat-key";
      readonly key: LiveChatKey;
      readonly text?: string;
      readonly alone?: boolean;
    }
  /** Typing to Nestor from the meeting: the chat box gets the keys. */
  | { readonly type: "typing"; readonly on: boolean };

/** What a window with the chat box keeps of them. */
export interface LiveChatState {
  /** The last chat shortcut pressed for this window; a new object each time. */
  readonly chatKey?: Extract<LiveChatEvent, { type: "chat-key" }>;
  /** Typing to Nestor from the meeting. */
  readonly typing?: Extract<LiveChatEvent, { type: "typing" }>;
}
