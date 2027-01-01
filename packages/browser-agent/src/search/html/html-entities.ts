import {
  NAMED_ENTITIES,
  HTML5_C1_REPLACEMENTS,
  HTML5_NAMED_ENTITIES,
} from "./html-entity-tables";

// Emoji and pictographs a board prints inside a scraped field: a colour
// location pin before the place, a sparkle before the role, a flag beside a
// country. Only symbol and pictograph code points are listed — no letter of
// any script falls in these ranges, so a Cyrillic, Arabic, Greek or CJK name
// passes through untouched.
const PICTOGRAPH_GLYPH_PATTERN =
  // Written as alternatives rather than one class: variation selectors, the
  // zero-width joiner and the keycap mark are combining characters, and a
  // character class mixing them with base characters is misleading.
  /[\u{1F000}-\u{1FAFF}]|[\u2600-\u27BF]|[\u2B00-\u2BFF]|[\u203C\u2049\u2122\u2139\u2934\u2935\u3030\u303D\u3297\u3299]|\uFE0E|\uFE0F|\u200D|\u20E3/gu;

/**
 * Removes emoji and pictographs from a short scraped field and settles the
 * space they leave, so a colour location pin never reaches the company line.
 * Letters are never removed: only symbol and pictograph ranges are listed.
 */
export function stripPictographGlyphs<T extends string | null | undefined>(
  value: T,
): T {
  if (typeof value !== "string") return value;
  const stripped = value
    .replace(PICTOGRAPH_GLYPH_PATTERN, " ")
    .replace(/[ \t]{2,}/gu, " ")
    .trim();
  if (stripped === value) return value;
  // A field that was nothing but pictographs keeps its original text rather
  // than becoming empty.
  return (stripped.length > 0 ? stripped : value) as T;
}

// Structured-data descriptions arrive as HTML on some boards ("<strong>Job
// Title<br></strong>Regional Manager"). Stored text must be plain so every
// screen reads it the same way.
export const HTML_MARKUP_PATTERN = /<\/?[a-z][^>]*>/i;

// Characters that carry no text: the replacement glyph a broken byte leaves
// behind (written out by some boards as the literal entity "&#65533;"), the
// two non-characters at the end of the BMP, and C0 controls other than tab and
// newline. Whatever they once were is already lost, so printing a black
// diamond in the middle of a job title only makes the loss visible.
// Control characters are exactly what this pattern exists to remove.
const UNDECODABLE_TEXT_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\uFFFD\uFFFE\uFFFF\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu;

/**
 * Drops characters that decode to nothing and tidies the gap they leave: the
 * spaces either side collapse and a separator stranded at an edge comes off,
 * so "Sales Development Representative Attribut<U+FFFD>" reads as a title rather
 * than as a decoding accident.
 */
export function dropUndecodableCharacters(value: string): string {
  return value
    .replace(UNDECODABLE_TEXT_PATTERN, "")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/^[\s,;:•·|–—-]+/u, "")
    .replace(/[\s,;:•·|–—-]+$/u, "");
}

const ENTITY_PATTERN = /&(?:#x[0-9a-f]+|#\d+|[a-z]+);/iu;

// Three passes is enough for every double-encoding seen in practice
// ("&amp;amp;" → "&amp;" → "&") and keeps a hostile page from looping.

function decodeHtmlEntitiesOnce(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/giu, (_match, hex: string) =>
      safeFromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/gu, (_match, decimal: string) =>
      safeFromCodePoint(Number.parseInt(decimal, 10)),
    )
    .replace(/&([a-z]+);/giu, (match, name: string) => {
      const replacement = NAMED_ENTITIES[name.toLowerCase()];
      return replacement ?? match;
    });
}

/**
 * Decodes HTML entities to a fixed point.
 *
 * A single pass left double-encoded text as an entity in the store, which is
 * how "Transportation Partners &amp;amp; Logistics" reached a company name and
 * was drawn on screen as "Transportation Partners &amp; Logistics". Decoding
 * repeats while the text still changes and still looks like an entity, so the
 * name is stored once, decoded, and every screen reading it shows the same
 * thing.
 */
export function decodeHtmlEntities(value: string): string {
  let decoded = value;
  for (;;) {
    if (!ENTITY_PATTERN.test(decoded)) {
      return decoded;
    }
    const next = decodeHtmlEntitiesOnce(decoded);
    if (next === decoded) {
      return decoded;
    }
    decoded = next;
  }
}

function safeFromCodePoint(codePoint: number): string {
  // 0xFFFD is the replacement glyph: a board writing "&#65533;" is telling us
  // the character was already lost, so decoding it back into a black diamond
  // only prints the loss into a job title.
  if (!Number.isFinite(codePoint) || codePoint === 0xfffd) {
    return "";
  }
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return "";
  }
}

function decodeHtml5CodePoint(codePoint: number): string {
  if (
    !Number.isFinite(codePoint) ||
    codePoint === 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return "\uFFFD";
  }
  if (codePoint >= 0x80 && codePoint <= 0x9f) {
    return String.fromCodePoint(HTML5_C1_REPLACEMENTS[codePoint] ?? codePoint);
  }
  return String.fromCodePoint(codePoint);
}

export function decodeHtmlEntitiesSinglePass(text: string): string {
  let amp = text.indexOf("&");
  if (amp === -1) return text;
  const len = text.length;
  let out = "";
  let cursor = 0;
  while (amp !== -1) {
    const semi = text.indexOf(";", amp + 1);
    if (semi === -1) break;
    const span = semi - amp - 1;
    let decoded: string | undefined;
    if (span >= 2 && span <= 32) {
      const c1 = text.charCodeAt(amp + 1);
      if (c1 === 35 /* '#' */) {
        const c2 = text.charCodeAt(amp + 2);
        if (c2 === 120 /* 'x' */ || c2 === 88 /* 'X' */) {
          if (span >= 3) {
            let cp = 0;
            let valid = true;
            for (let k = amp + 3; k < semi; k++) {
              const ch = text.charCodeAt(k);
              let digit: number;
              if (ch >= 48 && ch <= 57) digit = ch - 48;
              else if (ch >= 65 && ch <= 70) digit = ch - 55;
              else if (ch >= 97 && ch <= 102) digit = ch - 87;
              else {
                valid = false;
                break;
              }
              if (cp <= 0x10ffff) cp = cp * 16 + digit;
            }
            if (valid) decoded = decodeHtml5CodePoint(cp);
          }
        } else {
          let cp = 0;
          let valid = true;
          for (let k = amp + 2; k < semi; k++) {
            const ch = text.charCodeAt(k);
            if (ch < 48 || ch > 57) {
              valid = false;
              break;
            }
            if (cp <= 0x10ffff) cp = cp * 10 + (ch - 48);
          }
          if (valid) decoded = decodeHtml5CodePoint(cp);
        }
      } else if (span === 2) {
        const c2 = text.charCodeAt(amp + 2);
        if ((c1 === 108 && c2 === 116) || (c1 === 76 && c2 === 84)) {
          decoded = "<";
        } else if ((c1 === 103 && c2 === 116) || (c1 === 71 && c2 === 84)) {
          decoded = ">";
        } else {
          decoded = HTML5_NAMED_ENTITIES.get(text.slice(amp + 1, semi));
        }
      } else if (span === 3) {
        const c2 = text.charCodeAt(amp + 2);
        const c3 = text.charCodeAt(amp + 3);
        if (
          (c1 === 97 && c2 === 109 && c3 === 112) ||
          (c1 === 65 && c2 === 77 && c3 === 80)
        ) {
          decoded = "&";
        } else {
          decoded = HTML5_NAMED_ENTITIES.get(text.slice(amp + 1, semi));
        }
      } else if (span === 4) {
        const c2 = text.charCodeAt(amp + 2);
        const c3 = text.charCodeAt(amp + 3);
        const c4 = text.charCodeAt(amp + 4);
        if (c1 === 110 && c2 === 98 && c3 === 115 && c4 === 112) {
          decoded = " ";
        } else if (
          (c1 === 113 && c2 === 117 && c3 === 111 && c4 === 116) ||
          (c1 === 81 && c2 === 85 && c3 === 79 && c4 === 84)
        ) {
          decoded = '"';
        } else if (c1 === 97 && c2 === 112 && c3 === 111 && c4 === 115) {
          decoded = "'";
        } else {
          decoded = HTML5_NAMED_ENTITIES.get(text.slice(amp + 1, semi));
        }
      } else {
        decoded = HTML5_NAMED_ENTITIES.get(text.slice(amp + 1, semi));
      }
    }
    if (decoded !== undefined) {
      if (amp > cursor) out += text.slice(cursor, amp);
      out += decoded;
      cursor = semi + 1;
      amp = text.indexOf("&", cursor);
    } else {
      amp = text.indexOf("&", amp + 1);
    }
  }
  if (cursor === 0) return text;
  if (cursor < len) out += text.slice(cursor);
  return out;
}

export function normalizePlainText(value: string): string {
  const len = value.length;
  if (len === 0) return "";
  let out = "";
  let blankLines = 0;
  let pos = 0;
  while (pos <= len) {
    const nl = value.indexOf("\n", pos);
    const end = nl === -1 ? len : nl;
    let line = value.slice(pos, end).trim();
    if (line.length > 0) {
      if (line.indexOf("\u00a0") !== -1) {
        line = line.replace(/\u00a0/gu, " ").trim();
      }
      if (line.length > 0) {
        if (line.indexOf("\t") !== -1 || line.indexOf("  ") !== -1) {
          line = line.replace(/[ \t]+/gu, " ");
        }
        if (out.length > 0) {
          out += blankLines > 0 ? "\n\n" : "\n";
        }
        out += line;
        blankLines = 0;
      } else if (out.length > 0) {
        blankLines++;
      }
    } else if (out.length > 0) {
      blankLines++;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return out;
}
