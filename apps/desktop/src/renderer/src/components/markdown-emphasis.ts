import type { MarkdownEnding } from "./markdown-content";

/** A piece of the text that isn't shown, and the look that starts or ends there. */
export interface Cut {
  readonly from: number;
  readonly to: number;
  readonly look?: "bold" | "italic";
  readonly opens?: boolean;
}

/** What a mark touches on its outer side, where a sum, a call or a path goes on. */
type Touch = "" | "word" | "digit" | "bracket" | "path";

/** Stars or underscores in a row. Pairs use them up from the inside. */
interface Run {
  start: number;
  end: number;
  readonly mark: string;
  readonly length: number;
  readonly opens: boolean;
  readonly closes: boolean;
  readonly before: Touch;
  readonly after: Touch;
  /** A slash comes right before it, or right behind it. */
  readonly slashed: { readonly before: boolean; readonly after: boolean };
  /** How many round brackets are open here. */
  readonly depth: number;
  /** Where the last space before it is. */
  readonly space: number;
}

const isSpace = (char: string) => !char.trim();
const isPunctuation = (char: string) => /[\p{P}\p{S}]/u.test(char);
const size = ({ start, end }: Run) => end - start;

function touching(char: string, beyond: string, single: boolean): Touch {
  if (/\d/.test(char)) return "digit";
  if (/[a-z]/i.test(char)) return "word";
  if (char === "/" && (single || isSpace(beyond))) return "path";
  return "";
}

/** CommonMark's rules, without the marks that are surely a character. */
function sides(mark: string, length: number, [p, n, next]: string[]) {
  const [last = "", first = "", second = ""] = [p, n, next];
  const single = length === 1;
  const left =
    !isSpace(first) &&
    (!isPunctuation(first) || isSpace(last) || isPunctuation(last));
  const right =
    !isSpace(last) &&
    (!isPunctuation(last) || isSpace(first) || isPunctuation(first));
  const quoted = /["'“‘]/.test(last) && /["'”’]/.test(first);
  const inPath = last === "/" && (first === "/" || /\.\w/.test(first + second));
  if (quoted || inPath) return { opens: false, closes: false };
  const fileName = single ? /[./]/.test(first) : /^\.\W?$/.test(first + second);
  const opens = left && !/[,;:)\]}]/.test(first);
  const closes = !/[([{]/.test(last);
  if (mark === "_")
    return {
      opens: opens && (!right || isPunctuation(last)),
      closes: closes && right && (!left || isPunctuation(first)),
    };
  return {
    opens: opens && !fileName && !(single && last === "."),
    // Models forget the space in "**Note:**This" too often to show the stars.
    closes: closes && (right || /[.:!?…。：！？`]/.test(last)),
  };
}

function runAt(
  text: string,
  start: number,
  mark: string,
  { depth, space }: Pick<Run, "depth" | "space">,
): Run {
  const end = start + mark.length;
  const last = text.charAt(start - 1);
  const first = text.charAt(end);
  const single = mark.length === 1;
  return {
    ...sides(mark.charAt(0), mark.length, [last, first, text.charAt(end + 1)]),
    start,
    end,
    mark: mark.charAt(0),
    length: mark.length,
    before: /[)\]}]/.test(last)
      ? "bracket"
      : touching(last, text.charAt(start - 2), single),
    after:
      first === "(" ? "bracket" : touching(first, text.charAt(end + 1), single),
    slashed: { before: last === "/", after: first === "/" },
    depth,
    space,
  };
}

const oneWord = (from: Run, to: Run) => to.space < from.start;
const used = (from: Run, to: Run) =>
  Math.min(size(from), size(to)) > 1 ? 2 : 1;

/** With something real on an outer side it may be a sum, like a*(b)*c or 2**3. */
function fits(from: Run, to: Run) {
  const touch = from.before || to.after;
  if (from.before && to.after) return false;
  // A pattern for folders, like **/dist/**.
  if (from.slashed.after && to.slashed.before) return false;
  if (!touch) return true;
  if (touch === "digit") return false;
  return used(from, to) === 2 || (touch !== "bracket" && oneWord(from, to));
}

function pairs(from: Run, to: Run) {
  if (from.mark !== to.mark || to.depth < from.depth) return false;
  // CommonMark's "multiple of 3": in *a**b* the two in the middle are no pair.
  const both = (from.opens && from.closes) || (to.opens && to.closes);
  if (both && (from.length + to.length) % 3 === 0 && from.length % 3 !== 0)
    return false;
  return fits(from, to);
}

/** Pairs the marks of one line, always the innermost first. */
function pairing(cuts: Cut[]) {
  let open: Run[] = [];
  /** Below this, nothing fits a mark of that kind. It keeps long lines fast. */
  const floors = new Map<string, number>();
  function shorten(length: number) {
    open.length = length;
    for (const [kind, floor] of floors)
      if (floor > length) floors.set(kind, length);
  }
  function opener(to: Run) {
    const { mark, length, opens, after, slashed } = to;
    const kind = [
      mark,
      length % 3,
      size(to) > 1,
      opens,
      after,
      slashed.before,
    ].join();
    const floor = floors.get(kind) ?? 0;
    for (let index = open.length - 1; index >= floor; index -= 1)
      if (pairs(open[index]!, to)) return index;
    floors.set(kind, open.length);
    return -1;
  }
  function close(to: Run) {
    while (size(to)) {
      const index = opener(to);
      const from = open[index];
      if (!from) return;
      const width = used(from, to);
      // A name like __init__.
      if (to.mark === "_" && width === 2 && oneWord(from, to)) {
        shorten(index);
        to.start = to.end;
        return;
      }
      const look = width === 2 ? "bold" : "italic";
      cuts.push(
        { from: from.end - width, to: from.end, look, opens: true },
        { from: to.start, to: to.start + width, look },
      );
      from.end -= width;
      to.start += width;
      shorten(size(from) ? index + 1 : index);
    }
  }
  return {
    add(run: Run) {
      if (run.closes) close(run);
      if (run.opens && size(run)) open.push(run);
    },
    last: (least: number) =>
      open.findLast((run) => run.mark === "*" && size(run) >= least),
    newLine() {
      open = [];
      floors.clear();
    },
  };
}

/** Surely a mark: not a sum or a path, and not in a call like f(**options). */
const clear = (run: Run | undefined) =>
  run && !run.before && !run.slashed.after && !run.depth ? run : undefined;

/** In a text that isn't whole, its end closes what surely is a mark. */
function atEnd(
  text: string,
  cuts: Cut[],
  lines: ReturnType<typeof pairing>,
  ending: MarkdownEnding,
) {
  const bold = clear(lines.last(2));
  if (bold) {
    cuts.push({ from: bold.end - 2, to: bold.end, look: "bold", opens: true });
    bold.end -= 2;
  }
  const lean = clear(lines.last(1));
  // Plain words so far: with more in it, it may be a name like *args.
  const words = lean && text.slice(lean.start + lean.length);
  if (
    ending === "writing" &&
    lean &&
    size(lean) === 1 &&
    /^[\p{L}\p{N}][\p{L}\p{N} '’-]*$/u.test(words ?? "")
  )
    cuts.push({ from: lean.start, to: lean.end, look: "italic", opens: true });
}

/**
 * Which stars and underscores in this text are bold and italic, by CommonMark's
 * rules. Where those would take a character that is part of a sum, a path or a
 * name, it stays. `tokens` are its marks, brackets, spaces and line breaks.
 */
export function emphasis(
  text: string,
  tokens: readonly RegExpExecArray[],
  ending?: MarkdownEnding,
): Cut[] {
  const cuts: Cut[] = [];
  const lines = pairing(cuts);
  let depth = 0;
  let space = -1;
  /** Without a closing mark that isn't all there yet. */
  let end = text.length;
  function add(start: number, mark: string) {
    const run = runAt(text, start, mark, { depth, space });
    const last = !!ending && run.end === text.length && run.mark === "*";
    const open = last ? clear(lines.last(1)) : undefined;
    // The rest of the closing mark is still to come.
    const begun = !!open && run.closes && size(open) > run.length;
    if (begun) end = start;
    else lines.add(run);
    const nothing =
      run.length < 4 && !/[\w)\]}/.]/.test(text.charAt(start - 1));
    if (last && ending === "writing" && size(run) && (begun || nothing))
      cuts.push({ from: run.start, to: run.end });
  }
  for (const { index, 0: token, groups } of tokens) {
    if (groups?.mark) add(index, token);
    else if (token === "(") depth += 1;
    else if (token === ")") depth = Math.max(0, depth - 1);
    else if (groups?.space) space = index;
    else if (token === "\n") {
      lines.newLine();
      depth = 0;
    }
  }
  if (ending) atEnd(text.slice(0, end), cuts, lines, ending);
  return cuts.sort((a, b) => a.from - b.from);
}
