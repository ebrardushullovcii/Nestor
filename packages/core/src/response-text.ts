import { traceSafe } from "./trace-redaction.mjs";

export const MAX_LIVE_RESPONSE_TEXT_CHARS = 256 * 1024;
export const MAX_REPLAY_RESPONSE_TEXT_CHARS = 16 * 1024;

const NON_VISIBLE_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "svg",
  "template",
  "iframe",
  "noframes",
  "noembed",
]);

type ResponseTextRegion = "title" | "alert" | "body";

export interface HtmlElementLike {
  tagName: string;
  attrs: ReadonlyArray<{ name: string; value: string }>;
  childNodes?: ReadonlyArray<unknown>;
}

export interface HtmlTextLike {
  value: string;
}

export interface HtmlParserAdapter {
  parse: (html: string) => unknown;
  isElementNode: (node: unknown) => node is HtmlElementLike;
  isTextNode: (node: unknown) => node is HtmlTextLike;
}

function appendResponseText(
  region: { text: string; limit: number; truncated: boolean },
  next: string,
): void {
  if (region.truncated) return;
  const part = next.replace(/\s+/gu, " ").trim();
  if (!part) return;
  const joined = region.text ? `${region.text} ${part}` : part;
  region.truncated = joined.length > region.limit;
  if (region.truncated) {
    const prefix = joined
      .slice(0, region.limit - 1)
      .replace(/[\uD800-\uDBFF]$/u, "");
    region.text = `${prefix.replace(/\s+\S*$/u, "") || prefix}…`;
  } else region.text = joined;
}

const HTML_MARKUP_TAG_PATTERN =
  /(?:<!--|<!doctype\s+html\b|<\/?(?:html|head|body|title|meta|link|main|div|section|article|header|footer|form|nav|aside|span|strong|em|b|i|u|small|label|button|input|select|textarea|a|p|br|hr|ul|ol|li|dl|dt|dd|table|thead|tbody|tr|td|th|h[1-6]|pre|code|blockquote|img|figure|figcaption|dialog|details|summary|script|style|noscript|svg|template|iframe|noframes|noembed)(?:\s|\/?>))/iu;

function splitHtmlPrefix(body: string): { prefix: string; markup: string } {
  const cleaned = body.replace(/^\uFEFF/u, "");
  const match = HTML_MARKUP_TAG_PATTERN.exec(cleaned);
  if (!match || match.index === 0) return { prefix: "", markup: cleaned };
  const prefix = cleaned.slice(0, match.index).replace(/\s+/gu, " ").trim();
  return { prefix, markup: cleaned.slice(match.index) };
}

const TRUNCATED_RESPONSE_SUFFIX = "\n[Response body truncated]";

function applyMaxChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= TRUNCATED_RESPONSE_SUFFIX.length) {
    return text.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, "");
  }
  const budget = maxChars - TRUNCATED_RESPONSE_SUFFIX.length;
  const head = text
    .slice(0, budget)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trimEnd();
  return `${head}${TRUNCATED_RESPONSE_SUFFIX}`;
}

const TRUNCATED_JSON_START_PATTERN =
  /^(?:\{\s*"(?:[^"\\]|\\.)*"\s*:|\[\s*(?:\{\s*"|"|-?\d|true\b|false\b|null\b|\[))/u;

function isStructuredJsonBody(body: string, normalizedType?: string): boolean {
  if (
    normalizedType === "application/json" ||
    normalizedType?.endsWith("+json")
  ) {
    return true;
  }
  const trimmed = body.replace(/^\uFEFF/u, "").trim();
  if (
    trimmed.endsWith(TRUNCATED_RESPONSE_SUFFIX.trim()) &&
    TRUNCATED_JSON_START_PATTERN.test(trimmed)
  ) {
    return true;
  }
  if (
    !(
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    )
  ) {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function looksLikeHtmlMarkup(body: string): boolean {
  const cleaned = body.replace(/^\uFEFF/u, "");
  return HTML_MARKUP_TAG_PATTERN.test(cleaned);
}

/**
 * Shared HTML and oversized HTTP response compactor factory.
 * Callers bind their host HTML parser (parse5) so capture and replay share one
 * implementation without violating package import direction.
 */
export function createResponseTextCompactor(parser: HtmlParserAdapter) {
  function summarizeHtmlResponse(markup: string): string {
    // Parse on the host so a navigating document or a Trusted Types policy
    // cannot interfere with reading the response already received.
    const { prefix, markup: htmlMarkup } = splitHtmlPrefix(markup);
    const pending: Array<{
      node: unknown;
      region: ResponseTextRegion | "head";
    }> = [{ node: parser.parse(htmlMarkup), region: "body" }];
    const text = {
      title: { text: "", limit: 512, truncated: false },
      alert: { text: "", limit: 4096, truncated: false },
      body: { text: "", limit: 8192, truncated: false },
    };
    let sawTitle = false;
    while (pending.length) {
      const { node, region: parentRegion } = pending.pop()!;
      let region = parentRegion;
      if (parser.isElementNode(node)) {
        const attr = (name: string) =>
          node.attrs.find((entry) => entry.name === name)?.value;
        const style = attr("style") ?? "";
        if (
          NON_VISIBLE_TAGS.has(node.tagName) ||
          attr("hidden") !== undefined ||
          attr("aria-hidden")?.trim().toLowerCase() === "true" ||
          /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu.test(
            style,
          )
        )
          continue;
        if (node.tagName === "title") {
          if (sawTitle) continue;
          sawTitle = true;
          region = "title";
        } else if (node.tagName === "head") {
          region = "head";
        } else if (
          region === "body" &&
          (attr("role") === "alert" ||
            attr("role") === "alertdialog" ||
            attr("aria-live") === "assertive")
        ) {
          region = "alert";
        }
      }
      if (parser.isTextNode(node) && region !== "head")
        appendResponseText(text[region], node.value);
      if (
        node &&
        typeof node === "object" &&
        "childNodes" in node &&
        Array.isArray((node as { childNodes?: unknown[] }).childNodes)
      ) {
        const children = (node as { childNodes: unknown[] }).childNodes;
        for (let i = children.length - 1; i >= 0; i--) {
          const child = children[i];
          if (child) pending.push({ node: child, region });
        }
      }
    }
    const summary = [text.title.text, text.alert.text, text.body.text]
      .filter(Boolean)
      .join("\n");
    if (!prefix) return summary;
    return summary ? `${prefix} ${summary}` : prefix;
  }

  function compactResponseText(
    body: string,
    contentType?: string,
    options?: { maxChars?: number },
  ): string | undefined {
    const maxChars = options?.maxChars ?? MAX_LIVE_RESPONSE_TEXT_CHARS;
    const normalizedType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    const isHtmlContentType =
      normalizedType === "text/html" ||
      normalizedType === "application/xhtml+xml";
    const html =
      isHtmlContentType ||
      (!isStructuredJsonBody(body, normalizedType) &&
        looksLikeHtmlMarkup(body));
    if (html) {
      return applyMaxChars(
        String(traceSafe(summarizeHtmlResponse(body))),
        maxChars,
      );
    }
    if (body.includes("\0")) return undefined;
    return applyMaxChars(String(traceSafe(body)), maxChars);
  }

  return { summarizeHtmlResponse, compactResponseText };
}
