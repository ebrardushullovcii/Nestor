type MarkdownBlock =
  | { type: "paragraph"; content: string }
  | { type: "heading"; content: string; level: number }
  | { type: "unordered-list"; items: string[] }
  | { type: "ordered-list"; items: string[]; start: number }
  | { type: "blockquote"; content: string }
  | { type: "code"; content: string; language: string | null }
  | { type: "divider" };

/** How a text ends that isn't whole: more is coming, or it was cut off there. */
export type MarkdownEnding = "writing" | "cut";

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

/**
 * A last line that is only the start of a mark. It says nothing yet, so it is
 * left out until its first letter is there.
 */
const bareMark = /^\s*(?:[-+]|--|\*{1,3}|#{1,4}|>|`{1,2}|```[^`]*)\s*$/;

function parseMarkdownBlocks(
  content: string,
  ending?: MarkdownEnding,
): MarkdownBlock[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  const writing = () => ending === "writing" && index === lines.length - 1;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (writing() && bareMark.test(line)) break;

    if (line.trim().length === 0) {
      index += 1;
      continue;
    }

    const codeFenceMatch = line.match(/^\s*(`{3,})\s*([^\s`]*)[^`]*$/);
    if (codeFenceMatch) {
      index += 1;
      const codeLines: string[] = [];
      const fence = codeFenceMatch[1] ?? "";
      const closes = (codeLine: string) =>
        /^\s*`{3,}\s*$/.test(codeLine) &&
        codeLine.trim().length >= fence.length;

      while (index < lines.length && !closes(lines[index] ?? "")) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }

      if (index < lines.length) {
        index += 1;
      }

      blocks.push({
        type: "code",
        content: codeLines.join("\n"),
        language: codeFenceMatch[2] || null,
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

    // While it is written, a number and its dot are a list already.
    const orderedItem = () => {
      const text = lines[index] ?? "";
      const [, number, item] =
        (text.match(/^\s*(\d+)\.\s+(.+?)\s*$/) ??
          (writing() && text.match(/^\s*(\d+)\.\s*$/))) ||
        [];
      return number ? { number: Number(number), item: item ?? "" } : null;
    };
    const first = orderedItem();
    if (first) {
      const items = [first.item];
      let last = first.number;
      index += 1;

      while (index < lines.length) {
        const next = orderedItem();
        // The numbers count up from the first; "1." each time does too.
        if (next && [last, last + 1].includes(next.number)) {
          items.push(next.item);
          last = next.number;
        } else if (writing() && lines[index]?.trim() === String(last + 1)) {
          items.push("");
        } else break;
        index += 1;
      }

      blocks.push({ type: "ordered-list", items, start: first.number });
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
      if (
        nextLine.trim().length === 0 ||
        isBlockStarter(nextLine) ||
        (writing() && bareMark.test(nextLine))
      ) {
        break;
      }

      paragraphLines.push(nextLine.trimEnd());
      index += 1;
    }

    blocks.push({ type: "paragraph", content: paragraphLines.join("\n") });
  }

  return blocks.length > 0 || ending
    ? blocks
    : [{ type: "paragraph", content }];
}

/** Its class, or with it the first number of a list. */
export type ElementLook = string | { className: string; start: number };

// The live chat builds React elements. Each standalone pin builds DOM nodes
// once. Both keep model output in text nodes, never HTML or attributes.
type ElementBuilder<T> = (
  tag: keyof HTMLElementTagNameMap,
  look: ElementLook,
  children: (T | string)[],
) => T;

/** The words in a mark. Code in them is stepped over: its stars are its own. */
const words = (others: string) =>
  String.raw`(?:\x60[^\x60\n]+\x60|\x60(?![^\x60\n]+\x60)|[^\x60\n*_]|${others})+?`;
/** Not after a word, a bracket or a path: there a star is a sum or a file name. */
const before = String.raw`(?<![\w)\]}/.*\\])`;
const after = String.raw`(?![\w*(/]|[.:]\w)`;

/**
 * Links, code, bold, italic and line breaks, each with its own named part.
 * Anything that could be a real character of the text stays as it is. In a text
 * that isn't whole, its end closes what surely is a mark.
 */
const tokens = (ending?: MarkdownEnding) => {
  const end = ending ? "|$" : "";
  // Not in a bracket that is still open: it may be a call like f(**options).
  const boldEnd = ending
    ? String.raw`|${ending === "writing" ? String.raw`\*?` : ""}$(?<!\((?:[^()\n*]|\*(?!\*))*\*\*[^\n]*)`
    : "";
  return new RegExp(
    [
      String.raw`\[(?<label>[^\[\]\n]+)\]\((?<url>https?:\/\/[^\s)]+)(?:\)${end})`,
      String.raw`\x60(?<code>[^\x60\n]+)(?:\x60${end})`,
      String.raw`${before}\*\*(?=[^\s*/,.;:)]|\*[\p{L}\p{N}]|\.\w)(?<!["']\*\*(?=["']))` +
        String.raw`(?<stars>${words(String.raw`_|\*(?!\*)|\*(?=\*\*(?!\*))`)})` +
        String.raw`(?:(?<!\s)\*\*(?![\d*(/]|\.\w)${boldEnd})`,
      String.raw`(?<![\w\\])__(?<lines>(?:(?!__)\S)+[ \t](?:(?!__)[^\n])*)(?<!\s)__(?!\w)`,
      String.raw`${before}\*(?=[\p{L}\p{N}$\x60])(?<star>${words("_")})(?<!\s)\*${after}`,
      String.raw`${before}_(?=[\p{L}\p{N}\x60])(?<line>${words(String.raw`\*|(?<=\w)_(?=\w)`)})(?<!\s)_${after}`,
      ...(ending === "writing"
        ? [
            // Plain words so far: with more in it, it may be a name like *args.
            String.raw`${before}\*(?<lean>[\p{L}\p{N}][\p{L}\p{N} '’-]*)$`,
            String.raw`(?<!\w)\[(?<name>[^\[\]\n]+)\]\((?:h|ht|htt|https?:?\/{0,2})?$`,
            String.raw`(?<bare>${before}(?:\*{1,3}|\x60)$)`,
          ]
        : []),
      String.raw`\n`,
    ].join("|"),
    "gu",
  );
};
const patterns = {
  whole: tokens(),
  cut: tokens("cut"),
  writing: tokens("writing"),
};

function inline<T>(
  text: string,
  element: ElementBuilder<T>,
  ending?: MarkdownEnding,
): (T | string)[] {
  const nodes: (T | string)[] = [];
  let offset = 0;
  for (const match of text.matchAll(patterns[ending ?? "whole"])) {
    if (match.index > offset) nodes.push(text.slice(offset, match.index));
    const [token] = match;
    const { label, name, url, code, stars, lines, star, line, lean, bare } =
      match.groups!;
    const end = match.index + token.length;
    const title = label ?? name;
    const bold = stars ?? lines;
    const italic = star ?? line ?? lean;
    if (title) {
      const parts = [element("span", "font-medium text-foreground", [title])];
      if (url)
        parts.push(element("span", "text-muted-foreground", ["(" + url + ")"]));
      nodes.push(
        element("span", "inline-flex flex-wrap items-baseline gap-1", parts),
      );
    } else if (code) {
      nodes.push(
        element(
          "code",
          "rounded-(--radius-small) border border-border/35 bg-background/80 px-1.5 py-0.5 font-mono text-(length:--text-small) break-words text-foreground",
          [code],
        ),
      );
    } else if (bold) {
      nodes.push(
        element(
          "strong",
          "font-semibold text-foreground",
          // Closed, it has both its marks, and nothing in it is open.
          inline(
            bold,
            element,
            token.length < bold.length + 4 ? ending : undefined,
          ),
        ),
      );
    } else if (italic) {
      nodes.push(element("em", "italic", inline(italic, element)));
    } else if (!bare) {
      nodes.push(element("br", "", []));
    }
    offset = end;
  }
  if (offset < text.length) nodes.push(text.slice(offset));
  return nodes;
}

function renderBlock<T>(
  block: MarkdownBlock,
  element: ElementBuilder<T>,
  ending?: MarkdownEnding,
): T {
  switch (block.type) {
    case "heading":
      return element(
        "h3",
        block.level <= 2
          ? "font-display text-sm font-semibold text-foreground"
          : "text-sm font-semibold text-foreground",
        inline(block.content, element, ending),
      );
    case "unordered-list":
    case "ordered-list":
      return element(
        block.type === "ordered-list" ? "ol" : "ul",
        block.type === "ordered-list"
          ? {
              className: "grid list-decimal gap-1 pl-5 text-foreground",
              start: block.start,
            }
          : "grid list-disc gap-1 pl-5 text-foreground",
        block.items.map((item, index) =>
          element(
            "li",
            "pl-1",
            inline(
              item,
              element,
              index === block.items.length - 1 ? ending : undefined,
            ),
          ),
        ),
      );
    case "blockquote":
      return element(
        "blockquote",
        "border-l-2 border-border/40 pl-3 text-foreground-soft",
        inline(block.content, element, ending),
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
        inline(block.content, element, ending),
      );
  }
}

export const markdownLayout =
  "grid min-w-0 gap-2 break-words [overflow-wrap:anywhere] [&>*]:min-w-0";

export function markdownContent<T>(
  content: string,
  element: ElementBuilder<T>,
  /** For a text that isn't whole: what is still open looks finished already. */
  ending?: MarkdownEnding,
): T[] {
  const blocks = parseMarkdownBlocks(content, ending);
  return blocks.map((block, index) =>
    renderBlock(
      block,
      element,
      index === blocks.length - 1 ? ending : undefined,
    ),
  );
}
