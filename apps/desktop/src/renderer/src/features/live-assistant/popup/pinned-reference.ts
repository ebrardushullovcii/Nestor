import type { LivePin, LivePinnedNote, LivePinChange } from "@nestor/contracts";
import {
  markdownContent,
  markdownLayout,
} from "@renderer/components/markdown-content";
import { focusOutline, watchPopupView } from "./popup-view";

const labels = {
  answer: "Pinned answer",
  prep: "Pinned prep answer",
  brief: "Pinned job brief",
  company: "Pinned company overview",
  roles: "Pinned roles",
};
function element(
  tag: keyof HTMLElementTagNameMap,
  className: string,
  children: (string | HTMLElement)[],
) {
  const node = document.createElement(tag);
  node.className = className;
  for (const child of children) node.append(child);
  return node;
}

function renderPin(section: HTMLElement, pin: LivePin) {
  section.append(
    element("h1", "text-base font-semibold leading-snug", [pin.title]),
  );
  if (pin.detail)
    section.append(
      element("p", "whitespace-pre-wrap leading-5 text-foreground-soft", [
        pin.detail,
      ]),
    );
  if (pin.answer) {
    const answer = element(
      "div",
      markdownLayout,
      markdownContent(pin.answer, element),
    );
    answer.dataset.assistantMarkdown = "true";
    section.append(answer);
  }
}

function reorder(handle: HTMLButtonElement, card: HTMLElement) {
  const move = (up: boolean) => {
    const sibling = up ? card.previousElementSibling : card.nextElementSibling;
    if (!sibling) return;
    // Move the sibling so the grab handle retains keyboard and pointer focus.
    if (up) card.after(sibling);
    else card.before(sibling);
    card.scrollIntoView({ block: "nearest" });
  };
  handle.onkeydown = (event) => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    move(event.key === "ArrowUp");
  };
  handle.onpointerdown = (event) => {
    if (event.button !== 0) return;
    handle.setPointerCapture(event.pointerId);
  };
  handle.onpointermove = (event) => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const rect = card.getBoundingClientRect();
    if (event.clientY < rect.top) move(true);
    else if (event.clientY > rect.bottom) move(false);
  };
}

function makeCard({ id, pin }: LivePinnedNote, grouped: boolean) {
  const template = document.querySelector("template")!;
  const card = template.content.firstElementChild!.cloneNode(
    true,
  ) as HTMLElement;
  renderPin(card.querySelector("section")!, pin);
  const header = card.querySelector("header")!;
  if (!grouped) {
    header.remove();
    return card;
  }
  card.className =
    "flex flex-col shrink-0 min-h-28 min-w-48 max-w-full h-52 resize overflow-hidden rounded-lg border border-(--surface-panel-border)";
  const [handle, detach, close] = header.querySelectorAll("button");
  handle!.lastElementChild!.textContent = labels[pin.kind];
  reorder(handle!, card);
  const command = (action: "detach" | "close") =>
    void window.nestor.liveAssistant.setPopupView({ pinId: id, action });
  detach!.onclick = () => command("detach");
  close!.onclick = () => command("close");
  return card;
}

function installFocus(root: HTMLElement) {
  let selected: HTMLElement | null = null;
  function highlight(card: HTMLElement | null) {
    selected = card;
    for (const other of root.querySelectorAll("article"))
      other.style.opacity = card && other !== card ? "0.55" : "";
  }
  const base = root.className;
  root.onpointerdown = (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("button") && !target.closest("article")) return;
    highlight(target.closest("article"));
    void window.nestor.liveAssistant.setPopupView("focus");
  };
  watchPopupView((view) => {
    root.className = view === "focused" ? base + " " + focusOutline : base;
    if (view !== "focused") highlight(null);
  });
  return () => {
    if (selected && !selected.isConnected)
      void window.nestor.liveAssistant.setPopupView("restore");
    highlight(selected?.isConnected ? selected : null);
  };
}

/** One initial read, then only the added or removed note crosses IPC. */
export function showPinnedReference() {
  const api = window.nestor.liveAssistant;
  const root = document.querySelector("main")!;
  const board = document.getElementById("notes")!;
  const label = document.getElementById("label")!;
  const close = root.querySelector("button")!;
  close.onclick = () => void window.nestor.window.close();
  const refreshFocus = installFocus(root);
  const cards = new Map<number, HTMLElement>();
  const pending: LivePinChange[] = [];
  let grouped: boolean | undefined;
  function update(change: LivePinChange) {
    if (grouped === undefined) {
      pending.push(change);
      return;
    }
    if (!change.pin) {
      cards.get(change.id)?.remove();
      cards.delete(change.id);
    } else if (!cards.has(change.id)) {
      const card = makeCard(change, grouped);
      cards.set(change.id, card);
      board.prepend(card);
      board.scrollTop = 0;
      if (!grouped) label.textContent = labels[change.pin.kind];
    }
    if (grouped) label.textContent = "Pinned notes · " + cards.size;
    refreshFocus();
  }
  api.onPinChange(update);
  void api
    .readPins()
    .catch(() => null)
    .then((group) => {
      if (!group) {
        board.textContent = "This reference is no longer available.";
        return;
      }
      grouped = group.grouped;
      if (grouped) {
        close.title = "Close all grouped notes";
        close.setAttribute("aria-label", close.title);
        board.classList.add("gap-2", "p-2");
      }
      group.notes.forEach(update);
      pending.forEach(update);
      pending.length = 0;
    });
}
