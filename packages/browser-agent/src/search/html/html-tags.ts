import type { DefaultTreeAdapterTypes as Tree } from "parse5";

export const NON_TEXT_HTML_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "audio",
  "video",
  "embed",
]);

export const CHROME_HTML_TAGS = new Set(["nav", "aside", "footer"]);

export const BLOCK_HTML_TAGS = new Set([
  "p",
  "div",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "tr",
  "section",
  "article",
  "blockquote",
  "dd",
  "dt",
]);

export const TAG_BLOCK = 1;

export const TAG_NON_TEXT = 2;

export const TAG_CHROME = 4;

export const TAG_VOID = 8;

export const TAG_RAW_SKIP = 16;

export const TAG_RAW_ALL = 32;

export const TAG_RCDATA = 64;

export const TAG_P_CLOSING = 128;

export const HTML_TAG_FLAGS: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>();
  const add = (tags: Iterable<string>, flag: number) => {
    for (const tag of tags) map.set(tag, (map.get(tag) ?? 0) | flag);
  };
  add(BLOCK_HTML_TAGS, TAG_BLOCK);
  add(NON_TEXT_HTML_TAGS, TAG_NON_TEXT);
  add(CHROME_HTML_TAGS, TAG_CHROME);
  add(
    [
      "area",
      "base",
      "br",
      "col",
      "embed",
      "hr",
      "img",
      "input",
      "link",
      "meta",
      "param",
      "source",
      "track",
      "wbr",
    ],
    TAG_VOID,
  );
  add(["script", "style", "iframe", "noscript"], TAG_RAW_SKIP | TAG_RAW_ALL);
  add(["xmp", "noembed", "noframes"], TAG_RAW_ALL);
  add(["title", "textarea"], TAG_RCDATA);
  add(
    [
      "address",
      "aside",
      "details",
      "dl",
      "fieldset",
      "figcaption",
      "figure",
      "footer",
      "form",
      "header",
      "hgroup",
      "hr",
      "main",
      "menu",
      "nav",
      "pre",
      "search",
      "table",
    ],
    TAG_P_CLOSING,
  );
  return map;
})();

export const EMBEDDED_HTML_TAG_RE = /<[a-z!/]/iu;

export let lastTagSelfClosing = false;

export let lastTagHasOpenAttr = false;

export function readLowerTagName(
  html: string,
  start: number,
  end: number,
): string {
  for (let i = start; i < end; i++) {
    const c = html.charCodeAt(i);
    if (c >= 65 && c <= 90) {
      return html.slice(start, end).toLowerCase();
    }
  }
  return html.slice(start, end);
}

export function isAsciiAlpha(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isHtmlSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

export function scanTagNameEnd(html: string, start: number): number {
  const len = html.length;
  let i = start;
  while (i < len) {
    const c = html.charCodeAt(i);
    if (c === 62 /* '>' */ || c === 47 /* '/' */ || isHtmlSpace(c)) break;
    i++;
  }
  return i;
}

function isOpenAttrName(html: string, start: number, end: number): boolean {
  return (
    end - start === 4 &&
    (html.charCodeAt(start) | 32) === 111 &&
    (html.charCodeAt(start + 1) | 32) === 112 &&
    (html.charCodeAt(start + 2) | 32) === 101 &&
    (html.charCodeAt(start + 3) | 32) === 110
  );
}

export function scanTagClose(
  html: string,
  start: number,
  checkOpenAttr: boolean,
): number {
  const len = html.length;
  lastTagSelfClosing = false;
  lastTagHasOpenAttr = false;
  // Fast path: tag with no attributes (`<p>`, `</p>`, `<li>`, `</strong>`, etc.)
  if (start < len && html.charCodeAt(start) === 62 /* '>' */) {
    return start;
  }
  // 0: before attr name, 1: in attr name, 2: after attr name,
  // 3: before attr value, 4: unquoted value
  let state = 0;
  let attrStart = -1;
  let lastSlash = false;
  for (let i = start; i < len; i++) {
    const c = html.charCodeAt(i);
    if (state === 0) {
      if (c === 62 /* '>' */) {
        lastTagSelfClosing = lastSlash;
        return i;
      }
      if (c === 47 /* '/' */) {
        lastSlash = true;
      } else if (isHtmlSpace(c)) {
        lastSlash = false;
      } else {
        lastSlash = false;
        attrStart = i;
        state = 1;
      }
    } else if (state === 1) {
      if (c === 61 /* '=' */) {
        if (checkOpenAttr && isOpenAttrName(html, attrStart, i)) {
          lastTagHasOpenAttr = true;
        }
        state = 3;
      } else if (c === 62 /* '>' */) {
        if (checkOpenAttr && isOpenAttrName(html, attrStart, i)) {
          lastTagHasOpenAttr = true;
        }
        return i;
      } else if (c === 47 /* '/' */) {
        if (checkOpenAttr && isOpenAttrName(html, attrStart, i)) {
          lastTagHasOpenAttr = true;
        }
        lastSlash = true;
        state = 0;
      } else if (isHtmlSpace(c)) {
        if (checkOpenAttr && isOpenAttrName(html, attrStart, i)) {
          lastTagHasOpenAttr = true;
        }
        state = 2;
      }
    } else if (state === 2) {
      if (c === 61 /* '=' */) {
        state = 3;
      } else if (c === 62 /* '>' */) {
        return i;
      } else if (c === 47 /* '/' */) {
        lastSlash = true;
        state = 0;
      } else if (!isHtmlSpace(c)) {
        attrStart = i;
        state = 1;
      }
    } else if (state === 3) {
      if (c === 34 /* '"' */) {
        const q = html.indexOf('"', i + 1);
        if (q === -1) return -1;
        i = q;
        state = 0;
      } else if (c === 39 /* "'" */) {
        const q = html.indexOf("'", i + 1);
        if (q === -1) return -1;
        i = q;
        state = 0;
      } else if (c === 62 /* '>' */) {
        return i;
      } else if (!isHtmlSpace(c)) {
        state = 4;
      }
    } else if (c === 62 /* '>' */) {
      return i;
    } else if (isHtmlSpace(c)) {
      state = 0;
    }
  }
  return -1;
}

export function findRawTextClose(
  html: string,
  start: number,
  tag: string,
): { closeStart: number; afterClose: number } {
  const len = html.length;
  const tagLen = tag.length;
  let search = start;
  while (search < len) {
    const idx = html.indexOf("</", search);
    if (idx === -1) return { closeStart: len, afterClose: len };
    const nameStart = idx + 2;
    const nameEnd = nameStart + tagLen;
    if (nameEnd <= len) {
      let match = true;
      for (let k = 0; k < tagLen; k++) {
        if ((html.charCodeAt(nameStart + k) | 32) !== tag.charCodeAt(k)) {
          match = false;
          break;
        }
      }
      if (match) {
        if (nameEnd === len) {
          return { closeStart: idx, afterClose: len };
        }
        const boundary = html.charCodeAt(nameEnd);
        if (
          boundary === 62 /* '>' */ ||
          boundary === 47 /* '/' */ ||
          isHtmlSpace(boundary)
        ) {
          const gt = html.indexOf(">", nameEnd);
          return {
            closeStart: idx,
            afterClose: gt === -1 ? len : gt + 1,
          };
        }
      }
    }
    search = idx + 2;
  }
  return { closeStart: len, afterClose: len };
}

export function isElementNode(node: Tree.Node): node is Tree.Element {
  return "tagName" in node && typeof node.tagName === "string";
}

export function elementAttr(
  element: Tree.Element,
  name: string,
): string | null {
  const lower = name.toLowerCase();
  const attr = element.attrs.find(
    (entry) => entry.name.toLowerCase() === lower,
  );
  return attr ? attr.value : null;
}
