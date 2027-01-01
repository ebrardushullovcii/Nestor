import {
  decodeHtmlEntitiesSinglePass,
  HTML_MARKUP_PATTERN,
  dropUndecodableCharacters,
  decodeHtmlEntities,
  normalizePlainText,
} from "./html-entities";
import {
  TAG_BLOCK,
  TAG_NON_TEXT,
  TAG_CHROME,
  TAG_VOID,
  TAG_RAW_SKIP,
  TAG_RAW_ALL,
  TAG_RCDATA,
  TAG_P_CLOSING,
  HTML_TAG_FLAGS,
  EMBEDDED_HTML_TAG_RE,
  lastTagSelfClosing,
  lastTagHasOpenAttr,
  readLowerTagName,
  isAsciiAlpha,
  scanTagNameEnd,
  scanTagClose,
  findRawTextClose,
} from "./html-tags";

function emitScannedTextRun(
  html: string,
  start: number,
  end: number,
  stripPageChrome: boolean,
  embeddedDepth: number,
  allowRawEmbedded: boolean,
  parts: string[],
): void {
  if (start >= end) return;
  const raw =
    start === 0 && end === html.length ? html : html.slice(start, end);
  const decoded =
    raw.indexOf("&") === -1 ? raw : decodeHtmlEntitiesSinglePass(raw);
  if (
    embeddedDepth === 0 &&
    (allowRawEmbedded || decoded !== raw) &&
    EMBEDDED_HTML_TAG_RE.test(decoded)
  ) {
    scanHtmlToPlainText(decoded, stripPageChrome, 1, parts);
  } else {
    parts.push(decoded);
  }
}

function scanHtmlToPlainText(
  input: string,
  stripPageChrome: boolean,
  embeddedDepth: number,
  parts: string[],
): void {
  let html = input;
  if (html.indexOf("\r") !== -1) {
    html = html.replace(/\r\n?/gu, "\n");
  }
  if (html.indexOf("\0") !== -1) {
    html = html.replace(/\0/gu, "");
  }
  const len = html.length;
  if (len === 0) return;

  let lt = html.indexOf("<");
  if (lt === -1) {
    emitScannedTextRun(
      html,
      0,
      len,
      stripPageChrome,
      embeddedDepth,
      false,
      parts,
    );
    return;
  }

  let pos = 0;
  let skipTag: string | null = null;
  let skipDepth = 0;
  let inP = false;
  let inTr = false;
  let inDtDd = false;
  let topLiOpen = false;
  let openDialogDepth = 0;
  const listStack: boolean[] = [];

  while (pos < len) {
    lt = html.indexOf("<", pos);
    if (lt === -1) {
      if (skipTag === null) {
        emitScannedTextRun(
          html,
          pos,
          len,
          stripPageChrome,
          embeddedDepth,
          false,
          parts,
        );
      }
      break;
    }
    if (lt > pos && skipTag === null) {
      emitScannedTextRun(
        html,
        pos,
        lt,
        stripPageChrome,
        embeddedDepth,
        false,
        parts,
      );
    }
    if (lt + 1 >= len) {
      if (skipTag === null) parts.push("<");
      break;
    }
    const next = html.charCodeAt(lt + 1);
    if (next === 33 /* '!' */) {
      if (
        lt + 3 < len &&
        html.charCodeAt(lt + 2) === 45 /* '-' */ &&
        html.charCodeAt(lt + 3) === 45 /* '-' */
      ) {
        if (lt + 4 < len && html.charCodeAt(lt + 4) === 62 /* '>' */) {
          pos = lt + 5;
          continue;
        }
        if (
          lt + 5 < len &&
          html.charCodeAt(lt + 4) === 45 /* '-' */ &&
          html.charCodeAt(lt + 5) === 62 /* '>' */
        ) {
          pos = lt + 6;
          continue;
        }
        const commentEnd = html.indexOf("-->", lt + 4);
        pos = commentEnd === -1 ? len : commentEnd + 3;
        continue;
      }
      const bangEnd = html.indexOf(">", lt + 2);
      pos = bangEnd === -1 ? len : bangEnd + 1;
      continue;
    }
    if (next === 63 /* '?' */) {
      const piEnd = html.indexOf(">", lt + 2);
      pos = piEnd === -1 ? len : piEnd + 1;
      continue;
    }
    if (next === 47 /* '/' */) {
      if (lt + 2 >= len) break;
      const c2 = html.charCodeAt(lt + 2);
      if (c2 === 62 /* '>' */) {
        pos = lt + 3;
        continue;
      }
      if (!isAsciiAlpha(c2)) {
        const bogusEnd = html.indexOf(">", lt + 2);
        pos = bogusEnd === -1 ? len : bogusEnd + 1;
        continue;
      }
      const tagEnd = scanTagNameEnd(html, lt + 2);
      const tag = readLowerTagName(html, lt + 2, tagEnd);
      const closeEnd = scanTagClose(html, tagEnd, false);
      if (closeEnd === -1) break;
      pos = closeEnd + 1;

      if (skipTag !== null) {
        if (tag === skipTag) {
          skipDepth--;
          if (skipDepth === 0) skipTag = null;
        }
        continue;
      }
      const flags = HTML_TAG_FLAGS.get(tag) ?? 0;
      if ((flags & TAG_NON_TEXT) !== 0 || tag === "br") continue;
      if (stripPageChrome && (flags & TAG_CHROME) !== 0) continue;
      if (tag === "dialog" && stripPageChrome) {
        if (openDialogDepth > 0) {
          openDialogDepth--;
          parts.push(" ");
        }
        continue;
      }
      if (tag === "li") {
        parts.push("\n\n");
        if (listStack.length > 0) listStack[listStack.length - 1] = false;
        else topLiOpen = false;
        inP = false;
        continue;
      }
      if (tag === "td" || tag === "th") {
        parts.push(" ");
        inP = false;
        continue;
      }
      if ((flags & TAG_BLOCK) !== 0) {
        if (tag === "p") {
          inP = false;
        } else if (tag === "ul" || tag === "ol") {
          if (listStack.length > 0 && listStack.pop()) {
            parts.push("\n\n");
          }
          inP = false;
        } else if (tag === "tr") {
          inTr = false;
          inP = false;
        } else if (tag === "dd" || tag === "dt") {
          inDtDd = false;
          inP = false;
        }
        parts.push("\n\n");
        continue;
      }
      if ((flags & TAG_VOID) === 0) {
        parts.push(" ");
      }
      continue;
    }
    if (isAsciiAlpha(next)) {
      const tagEnd = scanTagNameEnd(html, lt + 1);
      const tag = readLowerTagName(html, lt + 1, tagEnd);
      const closeEnd = scanTagClose(
        html,
        tagEnd,
        skipTag === null && stripPageChrome && tag === "dialog",
      );
      if (closeEnd === -1) break;
      const selfClosing = lastTagSelfClosing;
      const hasOpenAttr = lastTagHasOpenAttr;
      pos = closeEnd + 1;

      const flags = HTML_TAG_FLAGS.get(tag) ?? 0;
      if (skipTag !== null) {
        if ((flags & TAG_RAW_ALL) !== 0) {
          pos = findRawTextClose(html, pos, tag).afterClose;
        } else if (tag === skipTag && (skipTag !== "svg" || !selfClosing)) {
          skipDepth++;
        }
        continue;
      }

      if ((flags & TAG_NON_TEXT) !== 0) {
        if (tag === "embed") continue;
        if (tag === "svg") {
          if (!selfClosing) {
            skipTag = "svg";
            skipDepth = 1;
          }
          continue;
        }
        if ((flags & TAG_RAW_SKIP) !== 0) {
          pos = findRawTextClose(html, pos, tag).afterClose;
          continue;
        }
        skipTag = tag;
        skipDepth = 1;
        continue;
      }
      if (
        stripPageChrome &&
        ((flags & TAG_CHROME) !== 0 || (tag === "dialog" && !hasOpenAttr))
      ) {
        skipTag = tag;
        skipDepth = 1;
        continue;
      }
      if ((flags & TAG_RCDATA) !== 0) {
        parts.push(" ");
        const { closeStart, afterClose } = findRawTextClose(html, pos, tag);
        emitScannedTextRun(
          html,
          pos,
          closeStart,
          stripPageChrome,
          embeddedDepth,
          true,
          parts,
        );
        parts.push(" ");
        pos = afterClose;
        continue;
      }
      if ((flags & TAG_RAW_ALL) !== 0) {
        parts.push(" ");
        const { closeStart, afterClose } = findRawTextClose(html, pos, tag);
        if (closeStart > pos) parts.push(html.slice(pos, closeStart));
        parts.push(" ");
        pos = afterClose;
        continue;
      }
      if (tag === "br") {
        parts.push("\n");
        continue;
      }
      if (tag === "li") {
        if (inP) {
          parts.push("\n\n");
          inP = false;
        }
        if (listStack.length > 0) {
          if (listStack[listStack.length - 1]) parts.push("\n\n");
          listStack[listStack.length - 1] = true;
        } else {
          if (topLiOpen) parts.push("\n\n");
          topLiOpen = true;
        }
        parts.push("\n• ");
        continue;
      }
      if (tag === "td" || tag === "th") {
        if (inP) {
          parts.push("\n\n");
          inP = false;
        }
        parts.push(" ");
        continue;
      }
      if ((flags & TAG_BLOCK) !== 0) {
        if (inP) {
          parts.push("\n\n");
          inP = false;
        }
        if (tag === "p") {
          inP = true;
        } else if (tag === "ul" || tag === "ol") {
          listStack.push(false);
        } else if (tag === "tr") {
          if (inTr) parts.push("\n\n");
          inTr = true;
        } else if (tag === "dd" || tag === "dt") {
          if (inDtDd) parts.push("\n\n");
          inDtDd = true;
        }
        parts.push("\n");
        continue;
      }
      if (inP && (flags & TAG_P_CLOSING) !== 0) {
        parts.push("\n\n");
        inP = false;
      }
      if (tag === "dialog" && stripPageChrome) {
        openDialogDepth++;
      }
      parts.push(" ");
      continue;
    }
    if (skipTag === null) parts.push("<");
    pos = lt + 1;
  }
}

/**
 * Converts listing HTML into readable plain text: block elements become line
 * breaks, list items become bullets, everything else is stripped. The result
 * keeps the paragraph rhythm the scorer's requirement detection relies on.
 */
export function htmlToPlainText(
  html: string,
  { stripPageChrome = false } = {},
): string {
  if (!html) {
    return "";
  }
  const parts: string[] = [];
  scanHtmlToPlainText(html, stripPageChrome, 0, parts);
  return normalizePlainText(parts.join(""));
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/**
 * The text to store for one listing field: markup stripped, HTML entities
 * decoded and undecodable characters dropped, so an employer written
 * "Rose, Klein &amp; Marias" is stored — and read back on every screen — as
 * "Rose, Klein & Marias", and no replacement glyph ever reaches a title.
 */
export function normalizeListingText<T extends string | null | undefined>(
  value: T,
): T {
  if (typeof value !== "string") return value;
  const decoded = HTML_MARKUP_PATTERN.test(value)
    ? htmlToPlainText(value)
    : decodeHtmlEntities(value);
  const normalized = dropUndecodableCharacters(decoded);
  // Required listing fields must stay non-empty: keep the original text rather
  // than normalizing a value away entirely.
  return (normalized.trim().length > 0 ? normalized : value) as T;
}
