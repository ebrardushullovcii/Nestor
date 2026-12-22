type MarkdownBlock =
  | { type: "paragraph"; content: string }
  | { type: "heading"; content: string; level: number }
  | { type: "unordered-list"; items: string[] }
  | { type: "ordered-list"; items: string[] }
  | { type: "blockquote"; content: string }
  | { type: "code"; content: string; language: string | null }
  | { type: "divider" };

const blockStarterPatterns = [
  /^\s*```/,
  /^\s{0,3}(#{1,4})\s+/,
  /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/,
  /^\s*[-*+]\s+/,
  /^\s*\d+\.\s+/,
  /^\s*>\s?/,
];

function isBlockStarter(line: string): boolean {
  return blockStarterPatterns.some((pattern) => pattern.test(line));
}

function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (line.trim().length === 0) {
      index += 1;
      continue;
    }

    const codeFenceMatch = line.match(/^\s*```([\w-]+)?\s*$/);
    if (codeFenceMatch) {
      index += 1;
      const codeLines: string[] = [];

      while (index < lines.length && !/^\s*```\s*$/.test(lines[index] ?? "")) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }

      if (index < lines.length) {
        index += 1;
      }

      blocks.push({
        type: "code",
        content: codeLines.join("\n"),
        language: codeFenceMatch[1] ?? null,
      });
      continue;
    }

    const headingMatch = line.match(/^\s{0,3}(#{1,4})\s+(.+?)\s*$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        content: headingMatch[2] ?? "",
        level: headingMatch[1]?.length ?? 1,
      });
      index += 1;
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: "divider" });
      index += 1;
      continue;
    }

    const unorderedListMatch = line.match(/^\s*[-*+]\s+(.+?)\s*$/);
    if (unorderedListMatch) {
      const items: string[] = [unorderedListMatch[1] ?? ""];
      index += 1;

      while (index < lines.length) {
        const nextLineMatch = (lines[index] ?? "").match(
          /^\s*[-*+]\s+(.+?)\s*$/,
        );
        if (!nextLineMatch) {
          break;
        }

        items.push(nextLineMatch[1] ?? "");
        index += 1;
      }

      blocks.push({ type: "unordered-list", items });
      continue;
    }

    const orderedListMatch = line.match(/^\s*\d+\.\s+(.+?)\s*$/);
    if (orderedListMatch) {
      const items: string[] = [orderedListMatch[1] ?? ""];
      index += 1;

      while (index < lines.length) {
        const nextLineMatch = (lines[index] ?? "").match(
          /^\s*\d+\.\s+(.+?)\s*$/,
        );
        if (!nextLineMatch) {
          break;
        }

        items.push(nextLineMatch[1] ?? "");
        index += 1;
      }

      blocks.push({ type: "ordered-list", items });
      continue;
    }

    const blockquoteMatch = line.match(/^\s*>\s?(.*)$/);
    if (blockquoteMatch) {
      const quoteLines: string[] = [blockquoteMatch[1] ?? ""];
      index += 1;

      while (index < lines.length) {
        const nextLineMatch = (lines[index] ?? "").match(/^\s*>\s?(.*)$/);
        if (!nextLineMatch) {
          break;
        }

        quoteLines.push(nextLineMatch[1] ?? "");
        index += 1;
      }

      blocks.push({ type: "blockquote", content: quoteLines.join("\n") });
      continue;
    }

    const paragraphLines = [line.trimEnd()];
    index += 1;

    while (index < lines.length) {
      const nextLine = lines[index] ?? "";
      if (nextLine.trim().length === 0 || isBlockStarter(nextLine)) {
        break;
      }

      paragraphLines.push(nextLine.trimEnd());
      index += 1;
    }

    blocks.push({ type: "paragraph", content: paragraphLines.join("\n") });
  }

  return blocks.length > 0 ? blocks : [{ type: "paragraph", content }];
}

// The live chat builds React elements. Each standalone pin builds DOM nodes
// once. Both keep model output in text nodes, never HTML or attributes.
type ElementBuilder<T> = (
  tag: keyof HTMLElementTagNameMap,
  className: string,
  children: (T | string)[],
) => T;

function inline<T>(text: string, element: ElementBuilder<T>): (T | string)[] {
  const nodes: (T | string)[] = [];
  const tokens =
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^\n]+?)__|\n/g;
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    if (match.index > offset) nodes.push(text.slice(offset, match.index));
    const [token, label, url, code, bold, strong] = match;
    if (label) {
      nodes.push(
        element("span", "inline-flex flex-wrap items-baseline gap-1", [
          element("span", "font-medium text-foreground", [label]),
          element("span", "text-muted-foreground", ["(" + url + ")"]),
        ]),
      );
    } else if (code) {
      nodes.push(
        element(
          "code",
          "rounded-(--radius-small) border border-border/35 bg-background/80 px-1.5 py-0.5 font-mono text-(length:--text-small) break-words text-foreground",
          [code],
        ),
      );
    } else if (bold || strong) {
      nodes.push(
        element(
          "strong",
          "font-semibold text-foreground",
          inline(bold ?? strong!, element),
        ),
      );
    } else {
      nodes.push(element("br", "", []));
    }
    offset = match.index + token.length;
  }
  if (offset < text.length) nodes.push(text.slice(offset));
  return nodes;
}

function renderBlock<T>(block: MarkdownBlock, element: ElementBuilder<T>): T {
  switch (block.type) {
    case "heading":
      return element(
        "h3",
        block.level <= 2
          ? "font-display text-sm font-semibold text-foreground"
          : "text-sm font-semibold text-foreground",
        inline(block.content, element),
      );
    case "unordered-list":
    case "ordered-list": {
      const ordered = block.type === "ordered-list";
      return element(
        ordered ? "ol" : "ul",
        ordered
          ? "grid list-decimal gap-1 pl-5 text-foreground"
          : "grid list-disc gap-1 pl-5 text-foreground",
        block.items.map((item) => element("li", "pl-1", inline(item, element))),
      );
    }
    case "blockquote":
      return element(
        "blockquote",
        "border-l-2 border-border/40 pl-3 text-foreground-soft",
        inline(block.content, element),
      );
    case "code": {
      const children: T[] = [];
      if (block.language)
        children.push(
          element(
            "p",
            "text-(length:--text-label-mono-xs) text-muted-foreground",
            [block.language],
          ),
        );
      children.push(
        element(
          "pre",
          "overflow-x-auto rounded-(--radius-chip) border border-border/35 bg-background/80 p-3 font-mono text-(length:--text-small) leading-6 text-foreground",
          [element("code", "", [block.content])],
        ),
      );
      return element("div", "grid gap-2", children);
    }
    case "divider":
      return element("hr", "border-0 border-t border-border/35", []);
    case "paragraph":
      return element(
        "p",
        "whitespace-pre-wrap break-words text-foreground",
        inline(block.content, element),
      );
  }
}

export const markdownLayout =
  "grid min-w-0 gap-2 break-words [overflow-wrap:anywhere] [&>*]:min-w-0";

export function markdownContent<T>(
  content: string,
  element: ElementBuilder<T>,
): T[] {
  return parseMarkdownBlocks(content).map((block) =>
    renderBlock(block, element),
  );
}
