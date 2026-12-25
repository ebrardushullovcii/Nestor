import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import { createLowlight } from "lowlight";
import type { CodePart } from "./code-lines";

/*
 * Loaded with the first code that names its language (load-colours.ts).
 * highlight.js reads the code and lowlight hands its result over as a tree
 * instead of HTML, so what the model wrote stays text.
 */
const reader = createLowlight({
  bash,
  c,
  cpp,
  csharp,
  css,
  go,
  java,
  javascript,
  json,
  python,
  rust,
  sql,
  typescript,
  xml,
});
// The other names of the languages come with them: ts, tsx, py, c#, html, …
reader.registerAlias({
  bash: ["shell", "console"],
  sql: ["postgresql", "mysql"],
});

const PLAIN = "text-foreground";
const KEYWORD = "text-(--code-keyword)";
const STRING = "text-(--code-string)";
const NUMBER = "text-(--code-number)";
const COMMENT = "text-(--code-comment)";
const NAME = "text-(--code-name)";
const TYPE = "text-(--code-type)";
const LOOKS: Record<string, string> = {
  keyword: KEYWORD,
  literal: KEYWORD,
  name: KEYWORD,
  "selector-tag": KEYWORD,
  string: STRING,
  regexp: STRING,
  // Code again, inside a string.
  subst: PLAIN,
  number: NUMBER,
  symbol: NUMBER,
  meta: NUMBER,
  comment: COMMENT,
  quote: COMMENT,
  title: NAME,
  attr: NAME,
  attribute: NAME,
  type: TYPE,
  built_in: TYPE,
  class_: TYPE,
  "selector-class": TYPE,
  "selector-id": TYPE,
};

type Tree = ReturnType<typeof reader.highlight>["children"][number];

/** `title class_` is a type and `title function_` a name: the last one known counts. */
function lookOf(className: unknown, outer: string | undefined) {
  if (!Array.isArray(className)) return outer;
  const names = className.map((name) => String(name).replace("hljs-", ""));
  return LOOKS[names.findLast((name) => name in LOOKS) ?? ""] ?? outer;
}

function partsOf(node: Tree, look?: string): CodePart[] {
  if (node.type === "text") return [{ text: node.value, look }];
  if (node.type !== "element") return [];
  const inner = lookOf(node.properties.className, look);
  return node.children.flatMap((child) => partsOf(child, inner));
}

/** The code in its colours; none for a language it doesn't know. */
export const colourCode = (code: string, language: string) =>
  reader.registered(language)
    ? reader.highlight(language, code).children.flatMap((node) => partsOf(node))
    : null;
