import type { LivePin, LivePinnedNote, LivePinChange } from "@nestor/contracts";
import {
  markdownContent,
  markdownLayout,
  type ElementLook,
  type CodeBlock,
} from "@renderer/components/markdown-content";
import { watchPopupView } from "./popup-view";
import {
  CODE_LOOK,
  codeLines,
  languageName,
  type CodeLine,
} from "../chat/code-lines";
import {
  loadColours,
  partsOfCode,
  type ColourCode,
} from "../chat/load-colours";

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
        "reading-text grid gap-0.5 rounded-(--radius-small) border border-primary/60 bg-muted px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft",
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

/** Not CSS `resize`: over that corner the browser always shows its own cursor. */
function sizeCorner(card: HTMLElement) {
  const corner = element(
    "div",
    "absolute right-0 bottom-0 size-4 cursor-nwse-resize touch-none bg-[linear-gradient(135deg,transparent_60%,currentColor_60%,currentColor_65%,transparent_65%,transparent_78%,currentColor_78%,currentColor_83%,transparent_83%)] text-muted-foreground",
    [],
  );
  corner.setAttribute("aria-hidden", "true");
  let from = { x: 0, y: 0, width: 0, height: 0 };
  corner.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    corner.setPointerCapture(event.pointerId);
    const { offsetWidth: width, offsetHeight: height } = card;
    from = { x: event.clientX, y: event.clientY, width, height };
  };
  corner.onpointermove = (event) => {
    if (!corner.hasPointerCapture(event.pointerId)) return;
    card.style.width = from.width + event.clientX - from.x + "px";
    card.style.height = from.height + event.clientY - from.y + "px";
  };
  card.append(corner);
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
    "flex flex-col shrink-0 min-h-28 min-w-48 max-w-full relative overflow-hidden rounded-lg border border-(--surface-panel-border)";
  card
    .querySelector("section")!
    .classList.add("scroll-edge-shadow", "[--scroll-edge-inset:0.625rem]");
  const [handle, detach, close] = header.querySelectorAll("button");
  handle!.lastElementChild!.textContent = labels[pin.kind];
  reorder(handle!, card);
  sizeCorner(card);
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

function span(className: string, text: string) {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = text;
  return node;
}

function drawLine({ lead, indent, parts, end }: CodeLine) {
  const line = span(CODE_LOOK.line, "");
  line.style.setProperty("--code-indent", indent);
  if (lead) line.append(span(CODE_LOOK.lead, lead));
  for (const { text, look } of parts)
    line.append(look ? span(look, text) : text);
  line.append(end);
  return line;
}

function copies(button: HTMLButtonElement, text: string) {
  const result = button.querySelector("[role=status]")!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  button.onclick = async () => {
    result.textContent = await navigator.clipboard.writeText(text).then(
      () => "Copied",
      () => "Copy failed",
    );
    clearTimeout(timer);
    timer = setTimeout(() => (result.textContent = ""), 1800);
  };
}

/** The code box of the chat (chat/answer-markdown.tsx) for a window without React. */
function pinCode({ content, language }: CodeBlock): HTMLElement {
  const template = document.querySelector<HTMLTemplateElement>("#code")!;
  const box = template.content.firstElementChild!.cloneNode(
    true,
  ) as HTMLElement;
  const code = box.querySelector("code")!;
  const name = languageName(language);
  box.className = CODE_LOOK.box;
  box.querySelector("header")!.className = CODE_LOOK.head;
  code.className = CODE_LOOK.code;
  const label = box.querySelector("span")!;
  label.className = CODE_LOOK.language;
  label.textContent = name;
  copies(box.querySelector("button")!, content);
  const draw = (colour?: ColourCode) =>
    code.replaceChildren(
      ...codeLines(partsOfCode(content, name.toLowerCase(), colour)).map(
        drawLine,
      ),
    );
  draw();
  if (name) void loadColours().then((colour) => colour && draw(colour));
  return box;
}

/**
 * Tips for the pin windows, which load no React. A native tooltip opens behind
 * a window that stays on top, so this one is drawn inside it from `data-tip`.
 */
function installTips() {
  const tip = document.createElement("div");
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  tip.className =
    "pointer-events-none fixed z-[70] max-w-[calc(100vw-1rem)] rounded-(--radius-field) border border-(--control-border) bg-popover px-3 py-2 text-(length:--text-small) leading-5 text-popover-foreground shadow-(--select-shadow)";
  document.body.append(tip);
  const hide = () => {
    tip.hidden = true;
  };
  const show = ({ target }: Event) => {
    const source =
      target instanceof Element && target.closest<HTMLElement>("[data-tip]");
    if (!source) return hide();
    tip.textContent = source.dataset.tip!;
    tip.hidden = false;
    const at = source.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = tip;
    const left = Math.min(at.left, innerWidth - width - 8);
    const below = at.bottom + 6;
    const top = below + height > innerHeight ? at.top - height - 6 : below;
    tip.style.left = Math.max(8, left) + "px";
    tip.style.top = Math.max(8, top) + "px";
  };
  document.addEventListener("pointerover", show);
  document.addEventListener("focusin", show);
  document.addEventListener("pointerdown", hide);
  document.addEventListener("focusout", hide);
  document.documentElement.addEventListener("pointerleave", hide);
}
