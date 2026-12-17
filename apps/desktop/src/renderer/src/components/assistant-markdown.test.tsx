// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { AssistantMarkdown } from "./assistant-markdown";

test("formatted replies preserve line breaks, nested code and literal HTML", () => {
  const content = [
    "## Outline",
    "A **short `example`**",
    "next line",
    "",
    "- one",
    "- __two__",
    "",
    "1. first",
    "2. second",
    "",
    "> quote",
    "> [example](https://example.com)",
    "",
    "---",
    "```html",
    "<script>nothing()</script>",
    "```",
    "",
    "<img src=x>",
  ].join("\n");
  const { container } = render(<AssistantMarkdown content={content} />);
  const root = container.querySelector("[data-assistant-markdown]")!;
  expect([...root.children].map((el) => el.tagName)).toEqual([
    "H3",
    "P",
    "UL",
    "OL",
    "BLOCKQUOTE",
    "HR",
    "DIV",
    "P",
  ]);
  expect(root.querySelector("strong code")?.textContent).toBe("example");
  expect(root.querySelectorAll("br")).toHaveLength(2);
  expect(root.querySelectorAll("li")).toHaveLength(4);
  expect(root.querySelector("ul strong")?.textContent).toBe("two");
  expect(root.querySelector("blockquote")?.textContent).toContain(
    "(https://example.com)",
  );
  expect(root.querySelector("pre code")?.textContent).toBe(
    "<script>nothing()</script>",
  );
  expect(root.querySelector("img, script, a")).toBeNull();
});
