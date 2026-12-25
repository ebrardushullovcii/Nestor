import { describe, expect, test } from "vitest";
import { markdownContent, type MarkdownEnding } from "./markdown-content";

type Node = {
  tag: string;
  children: (Node | string)[];
  start: number | undefined;
};

/** The parts as short tags, so a test shows both the words and their look. */
function look(node: Node | string): string {
  if (typeof node === "string") return node;
  const inner = node.children.map(look).join("");
  if (node.tag === "br") return "\n";
  if (["span", "div", "p"].includes(node.tag)) return inner;
  const start = node.start === undefined ? "" : ` ${node.start}`;
  return `<${node.tag}${start}>${inner}</${node.tag}>`;
}
const draw = (text: string, ending?: MarkdownEnding) =>
  markdownContent<Node>(
    text,
    (tag, look, children) => ({
      tag,
      children,
      start: typeof look === "string" ? undefined : look.start,
    }),
    { ending },
  )
    .map(look)
    .join("\n");

const REAL = [
  "(a+b)*(c+d)*(e)",
  "*.js, src/*.ts",
  "src/**/*.ts and test/**/*.ts",
  "2 * 3 * 4 and 2 ** 3 ** 4",
  "2**3 and 4**5, (a)**2 + (b)**2",
  "f(**a, **b) and f(*args, **kwargs)",
  "SELECT *, count(*) FROM orders",
  "__init__ and __main__, snake_case_name",
  "arr[0] and [Your name] and arr[i](x)",
  "[1, 2, 3]",
  "2 * 3 * 4",
  "a*b*c and int *p = a*b",
  "(*p)*(q) and /*note*/ and ^.*foo.*$",
  "**/dist/** and *.js or dist/*",
  '"*" and "*", "**" and "**"',
  "_, err = f(_)",
  "The answer is:\n42",
  "The fields are _id",
];

describe("the text of an answer", () => {
  test.each(REAL)("keeps every character: %s", (text) => {
    expect(draw(text)).toBe(text);
    expect(draw(text, "cut")).toBe(text);
    expect(draw(text, "writing")).toBe(text);
  });

  test("never touches code", () => {
    const code = "a = b * c * d\n# note\n1. x\n**p, [";
    for (const ending of [undefined, "cut", "writing"] as const)
      for (const last of ["", "*", "[", "_", "42", "-"]) {
        const text = code + last;
        for (const fence of ["```c++", "```ts title=x", "````"])
          expect(draw(`${fence}\n${text}`, ending)).toContain(
            `<pre><code>${text}</code></pre>`,
          );
        expect(draw("Use `x[1] ** y[", ending)).toContain("x[1] ** y[");
      }
    expect(draw("**use `a**b` and `*c`** now")).toBe(
      "<strong>use <code>a**b</code> and <code>*c</code></strong> now",
    );
  });

  test("hands code over as it was written", () => {
    const codeOf = (text: string, ending?: MarkdownEnding) => {
      const found: string[] = [];
      markdownContent(text, () => "", {
        ending,
        codeBox: ({ content, language }) => {
          found.push(language + ": " + content);
          return "";
        },
      });
      return found;
    };
    expect(codeOf("```py\na\n\n  b\n```\nend")).toEqual(["py: a\n\n  b"]);
    // The indent of a fence in a list is the list's.
    expect(codeOf("1. x\n\n   ```py\n   if a:\n     b\n   ```")).toEqual([
      "py: if a:\n  b",
    ]);
    // The closing fence arrives mark by mark and never shows as code.
    for (const marks of ["", "`", "``", "```"])
      expect(codeOf("```py\na\n" + marks, "writing")[0]?.trimEnd()).toBe(
        "py: a",
      );
    expect(codeOf("```py\na\n``", "cut")).toEqual(["py: a\n``"]);
  });

  test("keeps the numbers of a list", () => {
    expect(draw("42. The answer\n43. Next")).toBe(
      "<ol 42><li>The answer</li><li>Next</li></ol>",
    );
    expect(draw("1. One\n\n2. Two")).toBe(
      "<ol 1><li>One</li></ol>\n<ol 2><li>Two</li></ol>",
    );
    expect(draw("1. One\n3. Three")).toBe(
      "<ol 1><li>One</li></ol>\n<ol 3><li>Three</li></ol>",
    );
    expect(draw("1. One\n1. Two")).toBe("<ol 1><li>One</li><li>Two</li></ol>");
  });

  test.each([
    ["**CI**/**CD**/**QA**", "<b>CI</b>/<b>CD</b>/<b>QA</b>"],
    ["**Cost**(high)", "<b>Cost</b>(high)"],
    ["foo**bar**", "foo<b>bar</b>"],
    ["1.**Bold**", "1.<b>Bold</b>"],
    [
      "**Note:**This and **a** b**c**",
      "<b>Note:</b>This and <b>a</b> b<b>c</b>",
    ],
    ["foo*bar* and *foo*s", "foo<i>bar</i> and <i>foo</i>s"],
    ["*a*/*b*", "<i>a</i>/<i>b</i>"],
    ["中文**粗体**中文", "中文<b>粗体</b>中文"],
    ["*a **b** c*", "<i>a </i><b><i>b</i></b><i> c</i>"],
    ["**a *b* c**", "<b>a <i>b</i> c</b>"],
    ["x**y and **Bold**, 2**3", "x**y and <b>Bold</b>, 2**3"],
    [
      "__all__ = [__b__] and __two words__",
      "__all__ = [__b__] and <b>two words</b>",
    ],
  ])("draws bold and italic: %s", (text, drawn) => {
    const tags = drawn
      .replace(/(<\/?)b>/g, "$1strong>")
      .replace(/(<\/?)i>/g, "$1em>");
    for (const ending of [undefined, "cut", "writing"] as const)
      expect(draw(text, ending)).toBe(tags);
  });

  test("shows all the words behind an opening fence", () => {
    expect(draw("``` hello world\nx\n```")).toBe(
      "hello world<pre><code>x</code></pre>",
    );
  });

  test("still knows its marks", () => {
    expect(
      draw("**Bold:** *it* and _it too_, ***both***, __two words__, (*x*)."),
    ).toBe(
      "<strong>Bold:</strong> <em>it</em> and <em>it too</em>, <strong><em>both</em></strong>, <strong>two words</strong>, (<em>x</em>).",
    );
    expect(draw("**.NET** and [a](https://example.test/a_b*c)")).toBe(
      "<strong>.NET</strong> and a(https://example.test/a_b*c)",
    );
  });
});

describe("an answer being written", () => {
  test("shows no mark before its first letter, and looks finished after it", () => {
    const text =
      "**Give every order one key.** Then ***only*** *a repeat* updates it.\n\n- Write with an **upsert** on `order_id`\n- Keep it\n\n## The **short** one\nEnd";
    const whole = draw(text).replace(/<[^>]+>/g, "");
    for (let end = 1; end <= text.length; end += 1) {
      const shown = draw(text.slice(0, end), "writing");
      expect(shown).not.toMatch(/[*`#]|^-/m);
      expect(whole.startsWith(shown.replace(/<[^>]+>/g, ""))).toBe(true);
    }
    expect(draw("**Give ev", "writing")).toBe("<strong>Give ev</strong>");
    expect(draw("1. One\n2", "writing")).toBe(
      "<ol 1><li>One</li><li></li></ol>",
    );
  });

  test("keeps the last character when it was cut off", () => {
    for (const text of ["2 *", "a [", "Total:\n-", "Use **", "42."])
      expect(draw(text, "cut")).toBe(text);
    expect(draw("**Give every", "cut")).toBe("<strong>Give every</strong>");
  });
});

test("a line of thousands of marks is drawn, and fast", () => {
  const start = performance.now();
  for (const mark of [
    "*",
    "_",
    "**",
    "[",
    "`",
    "**a ",
    " _a",
    " *a",
    "**a** ",
    "*a_",
  ])
    for (const ending of [undefined, "cut", "writing"] as const)
      expect(draw(mark.repeat(20_000), ending).length).toBeGreaterThan(0);
  const nested = "*a ".repeat(20_000) + "a* ".repeat(20_000);
  expect(draw(nested)).toMatch(/^<em>/);
  expect(performance.now() - start).toBeLessThan(5_000);
});

describe("a table", () => {
  const TABLE = "| Store | Speed |\n|---|---:|\n| Redis | 1 ms |\n| Disk |";
  const DRAWN =
    "<table><thead><tr><th>Store</th><th>Speed</th></tr></thead><tbody>" +
    "<tr><td>Redis</td><td>1 ms</td></tr><tr><td>Disk</td><td></td></tr></tbody></table>";

  test("is drawn, also right after a sentence", () => {
    expect(draw(TABLE)).toBe(DRAWN);
    expect(draw("Compare:\n" + TABLE + "\n\nSo Redis.")).toBe(
      "Compare:\n" + DRAWN + "\nSo Redis.",
    );
  });

  test("keeps bars in code and behind a backslash", () => {
    expect(draw("| a | b |\n|--|--|\n| `x | y` | 1 \\| 2 |")).toContain(
      "<td><code>x | y</code></td><td>1 | 2</td>",
    );
  });

  test("never shows its bars while it is written", () => {
    const text = "Compare:\n" + TABLE;
    for (let end = 1; end <= text.length; end += 1)
      expect(draw(text.slice(0, end), "writing")).not.toMatch(/\||--/);
  });

  test("leaves other bars alone", () => {
    for (const text of ["a | b", "a || b\nc || d", "ls | grep x\n-- done"]) {
      expect(draw(text)).toBe(text);
      expect(draw(text, "writing")).toBe(text);
    }
  });
});
