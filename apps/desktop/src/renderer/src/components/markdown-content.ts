import { emphasis } from "./markdown-emphasis";
import { tableAt, type MarkdownTable } from "./markdown-table";

type MarkdownBlock =
  | { type: "paragraph"; content: string }
  | { type: "heading"; content: string; level: number }
  | { type: "unordered-list"; items: string[] }
  | { type: "ordered-list"; items: string[]; start: number }
  | { type: "blockquote"; content: string }
  | ({ type: "code"; indent: number } & CodeBlock)
  | { type: "divider" }
  | MarkdownTable;

export interface CodeBlock {
  content: string;
  language: string | null;
}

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

    const table = tableAt(lines, index, ending === "writing");
    if (table === "coming") break;
    if (table) {
      blocks.push(table.table);
      index += table.lines;
      continue;
    }

    const codeFenceMatch = line.match(/^\s*(`{3,})([^`]*)$/);
    if (codeFenceMatch) {
      index += 1;
      const codeLines: string[] = [];
      const fence = codeFenceMatch[1] ?? "";
      const closes = (codeLine: string) =>
        /^\s*`{3,}\s*$/.test(codeLine) &&
        codeLine.trim().length >= fence.length;

      // The first marks of the fence that closes it, not code.
      const closing = () =>
        writing() &&
        /^\s*`+\s*$/.test(lines[index] ?? "") &&
        (lines[index] ?? "").trim().length < fence.length;

      while (
        index < lines.length &&
        !closes(lines[index] ?? "") &&
        !closing()
      ) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }

      if (index < lines.length) {
        index += 1;
      }

      blocks.push({
        type: "code",
        content: codeLines.join("\n"),
        language: codeFenceMatch[2]?.trim() || null,
        indent: line.search(/`/),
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
        tableAt(lines, index, ending === "writing") ||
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

/**
 * Links, code and line breaks, each with its own named part, and what
 * `emphasis` reads. In a text that isn't whole, its end closes what is open.
 */
const tokens = (ending?: MarkdownEnding) => {
  const end = ending ? "|$" : "";
  return new RegExp(
    [
      String.raw`\[(?<label>[^\[\]\n]+)\]\((?<url>https?:\/\/[^\s)]+)(?:\)${end})`,
      String.raw`\x60(?<code>[^\x60\n]+)(?:\x60${end})`,
      ...(ending === "writing"
        ? [
            String.raw`(?<!\w)\[(?<name>[^\[\]\n]+)\]\((?:h|ht|htt|https?:?\/{0,2})?$`,
            String.raw`(?<bare>(?<![\w)\]}/.*\\])\x60$)`,
          ]
        : []),
      String.raw`(?<mark>(?<!\\)(?:\*+|_+))`,
      String.raw`(?<space>[ \t]+)`,
      String.raw`[()\n]`,
    ].join("|"),
    "gu",
  );
};
const patterns = {
  whole: tokens(),
  cut: tokens("cut"),
  writing: tokens("writing"),
};

interface Piece<T> {
  readonly node: T | string;
  readonly bold: boolean;
  readonly italic: boolean;
}

/** A link, code or a line break. */
function atom<T>(
  { label, name, url, code }: Record<string, string | undefined>,
  element: ElementBuilder<T>,
): T {
  const title = label ?? name;
  if (title) {
    const parts = [element("span", "font-medium text-foreground", [title])];
    if (url)
      parts.push(element("span", "text-muted-foreground", ["(" + url + ")"]));
    return element("span", "inline-flex flex-wrap items-baseline gap-1", parts);
  }
  if (code)
    return element(
      "code",
      "rounded-(--radius-small) border border-border/35 bg-background/80 px-1.5 py-0.5 font-mono text-(length:--text-small) break-words text-foreground",
      [code],
    );
  return element("br", "", []);
}

/** The text in pieces of one look each, without its marks. */
function pieces<T>(
  text: string,
  element: ElementBuilder<T>,
  ending?: MarkdownEnding,
): Piece<T>[] {
  const matches = [...text.matchAll(patterns[ending ?? "whole"])];
  const atoms = matches
    .filter(({ 0: token, groups }) => {
      const { label, name, code, bare } = groups ?? {};
      return !!(label ?? name ?? code ?? bare) || token === "\n";
    })
    .map(({ index, 0: token, groups = {} }) => ({
      from: index,
      to: index + token.length,
      ...(groups.bare ? {} : { node: atom(groups, element) }),
    }));
  const all: Piece<T>[] = [];
  let offset = 0;
  const open = { bold: 0, italic: 0 };
  const add = (node: T | string) =>
    all.push({ node, bold: open.bold > 0, italic: open.italic > 0 });
  const cuts = [...atoms, ...emphasis(text, matches, ending)];
  for (const cut of cuts.sort((a, b) => a.from - b.from)) {
    if (cut.from > offset) add(text.slice(offset, cut.from));
    if ("node" in cut) add(cut.node);
    else if ("look" in cut && cut.look) open[cut.look] += cut.opens ? 1 : -1;
    offset = cut.to;
  }
  if (offset < text.length) add(text.slice(offset));
  return all;
}

/** Neighbours with this look go into one element. */
function grouped<T>(
  all: readonly Piece<T>[],
  look: "bold" | "italic",
  draw: (group: readonly Piece<T>[], has: boolean) => (T | string)[],
): (T | string)[] {
  const nodes: (T | string)[] = [];
  for (let start = 0, end = 0; start < all.length; start = end) {
    const has = all[start]![look];
    while (end < all.length && all[end]![look] === has) end += 1;
    for (const node of draw(all.slice(start, end), has)) nodes.push(node);
  }
  return nodes;
}

function inline<T>(
  text: string,
  element: ElementBuilder<T>,
  ending?: MarkdownEnding,
): (T | string)[] {
  const italics = (group: readonly Piece<T>[]) =>
    grouped(group, "italic", (same, italic) => {
      const nodes = same.map(({ node }) => node);
      return italic ? [element("em", "italic", nodes)] : nodes;
    });
  return grouped(pieces(text, element, ending), "bold", (group, bold) =>
    bold
      ? [element("strong", "font-semibold text-foreground", italics(group))]
      : italics(group),
  );
}

function tableBlock<T>(
  { head, rows, right }: MarkdownTable,
  element: ElementBuilder<T>,
  ending?: MarkdownEnding,
): T {
  const row = (tag: "th" | "td", texts: readonly string[], last: boolean) =>
    element(
      "tr",
      "border-b border-border/35 last:border-b-0",
      texts.map((text, column) =>
        element(
          tag,
          [
            "py-1.5 pr-4 last:pr-0",
            tag === "th" ? "align-bottom font-semibold" : "align-top",
            right[column] ? "text-right tabular-nums" : "text-left",
          ].join(" "),
          inline(
            text,
            element,
            last && column === texts.length - 1 ? ending : undefined,
          ),
        ),
      ),
    );
  // Whole words where they fit: a column must not end up one letter wide.
  return element("div", "overflow-x-auto", [
    element(
      "table",
      "w-full border-collapse text-foreground [overflow-wrap:break-word]",
      [
        element("thead", "border-b border-border", [
          row("th", head, !rows.length),
        ]),
        element(
          "tbody",
          "",
          rows.map((texts, index) =>
            row("td", texts, index === rows.length - 1),
          ),
        ),
      ],
    ),
  ]);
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
              // Size the marker lane in digits, including enlarged call text.
              className:
                block.start + block.items.length > 100
                  ? "grid list-decimal gap-1 pl-[6ch] text-foreground"
                  : "grid list-decimal gap-1 pl-[4ch] text-foreground",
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
    case "table":
      return tableBlock(block, element, ending);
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

/** Its code without the indent of a fence that stands in a list. */
const ownCode = (content: string, indent: number) =>
  content.replace(new RegExp(`^[ \\t]{1,${indent}}`, "gm"), "");

export function markdownContent<T>(
  content: string,
  element: ElementBuilder<T>,
  options: {
    /** For a text that isn't whole: what is still open looks finished already. */
    ending?: MarkdownEnding | undefined;
    /** Draws the code instead of the plain box. */
    codeBox?: ((code: CodeBlock) => T) | undefined;
  } = {},
): T[] {
  const { ending, codeBox } = options;
  const blocks = parseMarkdownBlocks(content, ending);
  return blocks.map((block, index) => {
    if (block.type === "code" && codeBox) {
      const { content, indent, language } = block;
      return codeBox({
        content: indent ? ownCode(content, indent) : content,
        language,
      });
    }
    return renderBlock(
      block,
      element,
      index === blocks.length - 1 ? ending : undefined,
    );
  });
}
