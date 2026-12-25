import type { CodeBlock } from "@renderer/components/markdown-content";
import {
  CODE_LOOK,
  codeLines,
  languageName,
  type CodeLine,
} from "../conversation/code-lines";
import {
  loadColours,
  partsOfCode,
  type ColourCode,
} from "../conversation/load-colours";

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

/** The code box of the chat (conversation/code-box.tsx) for a window without React. */
export function pinCode({ content, language }: CodeBlock): HTMLElement {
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
