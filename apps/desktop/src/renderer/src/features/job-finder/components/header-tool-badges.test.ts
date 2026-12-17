import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** The text of one CSS rule, from its selector to its closing brace. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
}

/** The markup inside the first element carrying this class or attribute. */
function inside(source: string, marker: string): string {
  const start = source.indexOf(marker);
  expect(start, marker).toBeGreaterThanOrEqual(0);
  const open = source.lastIndexOf("<span", start);
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source.startsWith("<span", at)) depth += 1;
    if (source.startsWith("</span>", at)) {
      depth -= 1;
      if (depth === 0) return source.slice(open, at);
    }
  }
  return source.slice(open);
}

// 11-03: "top right when there is numbers just doesnt look right cuz icon is
// hidden". Every header tool's count or status sits in the button's row,
// after the label (after the icon when the label folds away), never on the
// icon's corner.
describe("header tool badges leave their icon whole", () => {
  it("the Browser status follows the glyph instead of covering its corner", () => {
    const css = read("./browser-peek.css");
    const badge = rule(css, ".browser-trigger-badge");
    expect(badge).not.toMatch(/position:\s*absolute/);
    expect(badge).not.toMatch(/\b(right|top):/);
    expect(
      rule(css, ".browser-peek-trigger.is-needs-you .browser-trigger-badge"),
    ).not.toMatch(/\b(right|top):/);
    expect(css).not.toContain("is-corner");

    const tsx = read("./browser-peek.tsx");
    expect(inside(tsx, 'className="browser-trigger-icon"')).not.toContain(
      "browser-trigger-badge",
    );
    expect(tsx).toContain('className="browser-trigger-badge"');
  });

  it("the Assistant working dot follows the label instead of covering the sparkle", () => {
    const tsx = read("../assistant/assistant-toggle.tsx");
    expect(inside(tsx, "className={HEADER_TOOL_ICON_CLASS}")).not.toContain(
      "data-assistant-working-dot",
    );
    const dot = tsx.slice(
      tsx.lastIndexOf("className=", tsx.indexOf("data-assistant-working-dot")),
      tsx.indexOf("data-assistant-working-dot"),
    );
    expect(dot).not.toMatch(/\babsolute\b|-top-|-right-/);
  });
});
