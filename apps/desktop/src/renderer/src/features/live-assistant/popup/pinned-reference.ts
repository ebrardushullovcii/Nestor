import type { LivePin, LivePinnedNote, LivePinChange } from "@nestor/contracts";
import {
  markdownContent,
  markdownLayout,
  type ElementLook,
} from "@renderer/components/markdown-content";
import { pinCode } from "./pin-code";
import { installTips } from "./pin-tips";
import { watchPopupView } from "./popup-view";

const labels = {
  answer: "Pinned answer",
  prep: "Pinned prep answer",
  brief: "Pinned job brief",
  company: "Pinned company overview",
  roles: "Pinned roles",
};
function element(
  tag: keyof HTMLElementTagNameMap,
  look: ElementLook,
  children: (string | HTMLElement)[],
) {
  const node = document.createElement(tag);
  Object.assign(node, typeof look === "string" ? { className: look } : look);
  for (const child of children) node.append(child);
  return node;
}

function renderPin(section: HTMLElement, pin: LivePin) {
  // A pinned answer keeps the call's look: the question small, the answer large.
  if (pin.asked)
    section.append(
      element(
        "div",
        "reading-text grid gap-0.5 rounded-(--radius-small) rounded-l-none border-l-2 border-l-primary bg-muted px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft",
        [
          element("p", "text-xs font-semibold", [pin.asked]),
          element(
            "h1",
            "text-(length:--text-small) font-normal leading-5 tracking-normal",
            [pin.title],
          ),
        ],
      ),
    );
  else
    section.append(
      element("h1", "reading-text text-base font-semibold leading-snug", [
        pin.title,
      ]),
    );
  if (pin.detail)
    section.append(
      element(
        "p",
        "reading-text whitespace-pre-wrap text-sm leading-5 text-foreground-soft",
        [pin.detail],
      ),
    );
  if (pin.answer) {
    const answer = element(
      "div",
      markdownLayout +
        " reading-text text-base leading-6 [&_p]:[font-size:inherit] [&_p]:[line-height:inherit]",
      markdownContent(pin.answer, element, {
        ending: pin.unfinished ? "cut" : undefined,
        codeBox: pinCode,
      }),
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
    "flex flex-col shrink-0 min-h-28 min-w-48 max-w-full resize overflow-hidden rounded-lg border border-(--surface-panel-border)";
  card
    .querySelector("section")!
    .classList.add("scroll-edge-shadow", "[--scroll-edge-inset:0.625rem]");
  const [handle, detach, close] = header.querySelectorAll("button");
  handle!.lastElementChild!.textContent = labels[pin.kind];
  reorder(handle!, card);
  const command = (action: "detach" | "close") =>
    void window.nestor.liveAssistant
      .setPopupView({ pinId: id, action })
      .catch(() => {
        const label = document.getElementById("label")!;
        label.textContent = "That didn’t work. Try again.";
      });
  detach!.onclick = () => command("detach");
  close!.onclick = () => command("close");
  return card;
}

/** One initial read, then only the added or removed note crosses IPC. */
export function showPinnedReference() {
  const api = window.nestor.liveAssistant;
  installTips();
  const root = document.querySelector("main")!;
  const board = document.getElementById("notes")!;
  const label = document.getElementById("label")!;
  const close = root.querySelector("button")!;
  close.onclick = () => void window.nestor.window.close();
  watchPopupView(() => undefined);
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
      // As tall as its text, but a long one leaves room for the next.
      const most = board.clientHeight * 0.75;
      if (grouped && card.offsetHeight > most) card.style.height = most + "px";
      if (!grouped) label.textContent = labels[change.pin.kind];
    }
    if (grouped) label.textContent = "Pinned notes · " + cards.size;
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
        close.dataset.tip = "Close all grouped notes";
        close.setAttribute("aria-label", close.dataset.tip);
        board.classList.add("gap-2", "p-2");
      }
      group.notes.forEach(update);
      pending.forEach(update);
      pending.length = 0;
    });
}
