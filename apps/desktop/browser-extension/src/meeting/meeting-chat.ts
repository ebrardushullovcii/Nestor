import { visible, local, nameOf } from "./participants";
import type { ChatMessage } from "./types";

// Allow only dedicated message bodies in a meeting chat pane. No fetching,
// opening panels, walking the whole log or following links from messages.
const pane =
  '[data-tid="meeting-chat"],[data-tid="chat-pane"],[aria-label="In-call messages" i],[aria-label="Meeting chat" i],.chat-container';
const body =
  '[data-message-text],[data-tid="chat-pane-message"],[data-tid="message-body"],.chat-item__chat-info-msg';
export function recentChat(root: Document): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const panel of root.querySelectorAll(pane)) {
    if (!visible(panel)) continue;
    const bounds = panel.getBoundingClientRect();
    const nodes = panel.querySelectorAll<HTMLElement>(body);
    for (const node of Array.from(nodes).slice(-12)) {
      if (
        !visible(node) ||
        node.closest(pane) !== panel ||
        local(node) ||
        node.parentElement?.closest(body)
      )
        continue;
      const r = node.getBoundingClientRect();
      if (
        r.right <= Math.max(0, bounds.left) ||
        r.left >= Math.min(innerWidth, bounds.right) ||
        r.bottom <= Math.max(0, bounds.top) ||
        r.top >= Math.min(innerHeight, bounds.bottom)
      )
        continue;
      const text = node.innerText.trim().slice(0, 1200);
      if (!text) continue;
      const author = nameOf(
        node.closest<HTMLElement>("[data-message-author]")?.dataset
          .messageAuthor,
      );
      messages.push(author ? { author, text } : { text });
    }
  }
  return messages.slice(-3);
}
