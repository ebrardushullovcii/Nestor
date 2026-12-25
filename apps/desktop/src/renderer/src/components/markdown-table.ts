export interface MarkdownTable {
  readonly type: "table";
  readonly head: readonly string[];
  readonly rows: readonly (readonly string[])[];
  /** The columns whose text ends at the right, as numbers do. */
  readonly right: readonly boolean[];
}

const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** A divider as far as it is written. */
const DIVIDER_BEGUN = /^[\s|:-]*$/;

/** Between its bars. One in code, or behind a backslash, is text. */
function cells(line: string): string[] {
  const parts = line.trim().match(/(?:`[^`]*`|\\.|[^|\\]|\\$)+|\|/g) ?? [];
  const all: string[] = [];
  let open = "";
  for (const part of parts)
    if (part === "|") {
      all.push(open);
      open = "";
    } else open = part;
  if (line.trim().startsWith("|")) all.shift();
  if (open.trim()) all.push(open);
  return all.map((cell) => cell.trim().replaceAll("\\|", "|"));
}

/**
 * The table that starts on this line and how many lines it has. "coming": its
 * first line is there, and what follows is not enough yet to know.
 */
export function tableAt(
  lines: readonly string[],
  at: number,
  writing: boolean,
): { table: MarkdownTable; lines: number } | "coming" | null {
  const line = lines[at] ?? "";
  if (!line.includes("|")) return null;
  const next = lines[at + 1];
  const last = lines.length - 1;
  const head = cells(line);
  const divider =
    next !== undefined && DIVIDER.test(next) && next.includes("|");
  if (divider && cells(next).length === head.length) {
    let end = at + 2;
    while (lines[end]?.includes("|")) end += 1;
    const rows = lines.slice(at + 2, end).map((row) => {
      const own = cells(row);
      return head.map((_, column) => own[column] ?? "");
    });
    const right = cells(next).map((cell) => /^-+:$/.test(cell));
    return { table: { type: "table", head, rows, right }, lines: end - at };
  }
  const begun =
    at === last || (at + 1 === last && DIVIDER_BEGUN.test(next ?? ""));
  return writing && begun && line.trimStart().startsWith("|") ? "coming" : null;
}
