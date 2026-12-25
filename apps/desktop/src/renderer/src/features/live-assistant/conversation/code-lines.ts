/** A piece of code in one colour. */
export interface CodePart {
  readonly text: string;
  /** The class of its colour; none for plain code. */
  readonly look?: string | undefined;
}

export interface CodeLine {
  /** The spaces and tabs it starts with, as written. */
  readonly lead: string;
  /** How far in it starts, for a style. */
  readonly indent: string;
  readonly parts: readonly CodePart[];
  /** Its line break, so that selected code keeps it. */
  readonly end: string;
}

const TAB = 4;

/**
 * The look of a code box, for the chat (React) and the pins (plain DOM).
 * Each line is a block of its own (`code-line` in globals.css). The spaces it
 * starts with are out of the flow: a long word can't wrap away from them.
 */
export const CODE_LOOK = {
  box: "min-w-0 rounded-(--radius-chip) border border-border bg-background text-foreground",
  // Buttons keep their size when the text around them grows.
  head: "flex min-h-6 items-center justify-between gap-2 pt-1 pr-1 pl-3 [--spacing:0.25rem] [--text-xs:0.75rem]",
  language: "min-w-0 truncate text-xs text-muted-foreground",
  code: "block px-3 pt-1 pb-3 font-mono text-(length:--text-small) leading-5 whitespace-pre-wrap wrap-anywhere tab-4",
  line: "code-line",
  lead: "absolute left-0 max-w-full overflow-hidden indent-0 whitespace-pre",
} as const;

/** The language of a fence, without what else may stand there: "ts title=a.ts". */
export const languageName = (fence: string | null) =>
  fence?.split(/[\s{:,]/, 1)[0] ?? "";

function split(parts: readonly CodePart[]): CodePart[][] {
  const lines: CodePart[][] = [[]];
  for (const { text, look } of parts)
    for (const [at, piece] of text.split("\n").entries()) {
      if (at) lines.push([]);
      if (piece) lines.at(-1)!.push({ text: piece, look });
    }
  return lines;
}

function lineOf(all: readonly CodePart[], end: string): CodeLine {
  const lead = /^[ \t]*/.exec(all.map(({ text }) => text).join(""))![0];
  let columns = 0;
  for (const space of lead)
    columns += space === "\t" ? TAB - (columns % TAB) : 1;
  let left = lead.length;
  const parts = all.flatMap(({ text, look }) => {
    const rest = text.slice(left);
    left = Math.max(0, left - text.length);
    return rest ? { text: rest, look } : [];
  });
  // Deep in a narrow popup the words need the room more than the indent does.
  return { lead, indent: `min(${columns}ch, 40%)`, parts, end };
}

/** Code as lines to draw. An empty last line isn't one: more may come there. */
export function codeLines(parts: readonly CodePart[]): CodeLine[] {
  const lines = split(parts);
  const drawn =
    lines.length > 1 && !lines.at(-1)!.length ? lines.slice(0, -1) : lines;
  return drawn.map((line, at) =>
    lineOf(line, at < lines.length - 1 ? "\n" : ""),
  );
}

export const sameLine = (a: CodeLine, b: CodeLine) =>
  a.lead === b.lead &&
  a.end === b.end &&
  a.parts.length === b.parts.length &&
  a.parts.every(
    ({ text, look }, at) =>
      text === b.parts[at]!.text && look === b.parts[at]!.look,
  );
