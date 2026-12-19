import {
  parse,
  parseFragment,
  type DefaultTreeAdapterTypes as Tree,
} from "parse5";
import type {
  ExtractedListingDetail,
  ExtractListingDetailInput,
} from "@nestor/contracts";
import { publicationDate } from "./posting-date";
import { postingUrlKey } from "./known-listings";

/**
 * Reads the body of a job listing out of its own page HTML, without a browser.
 *
 * Source-generic on purpose (ADR 0007): the reader knows schema.org, Open
 * Graph, and ordinary HTML, never a board. A published `JobPosting` record
 * can omit requirements that appear elsewhere on the page. This reader
 * preserves the published facts; the workflow also reads visible listing
 * text before treating the description as complete.
 */

export const LISTING_PAGE_OMISSION_MARKER =
  "[Page text excerpt: middle omitted]";

type PublishedListingDetail = ExtractedListingDetail & {
  publishedWorkFacts: JsonRecord;
};

/**
 * Reads the page's own JobPosting record. Returns null when the page publishes
 * none; the caller then hands the page's text to the model.
 */
export function extractListingDetailFromHtml(
  input: ExtractListingDetailInput,
): PublishedListingDetail | null {
  return extractJobPostingFromJsonLd(takeScripts(input.html).scripts, input);
}

// ---------------------------------------------------------------------------
// JSON-LD
// ---------------------------------------------------------------------------

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Script attributes follow HTML character reference rules, unlike the raw JSON body. */
export function scriptType(attributes: string): string {
  if (!attributes.toLowerCase().includes("type")) return "";
  const script = parseFragment("<script" + attributes + "></script>")
    .childNodes[0];
  return script && isElementNode(script)
    ? (elementAttr(script, "type") ?? "").trim().toLowerCase()
    : "";
}

/**
 * Script bodies taken out of a page before it is parsed. A board's
 * hydration payload is often most of its page, and the parser would build it
 * character by character only for this reader to keep its literal job arrays
 * and published JSON-LD. Each script stays in place, empty, so the page keeps
 * its shape; text the parser would not read as a script (comments and the
 * raw-text elements) is left as it is.
 */
export function takeScripts(html: string): {
  markup: string;
  scripts: { type: string; body: string }[];
} {
  const scripts: { type: string; body: string }[] = [];
  const markup = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(style|textarea|title|xmp|iframe|noembed|noframes|noscript)(?=[\s/>])[^>]*>[\s\S]*?(?:<\/\1(?=[\s/>])[^>]*>|$)|<script(?=[\s/>])([^>]*)>([\s\S]*?)(?:<\/script(?=[\s/>])[^>]*>|$)/giu,
    (
      match,
      raw: string | undefined,
      attributes: string | undefined,
      body: string | undefined,
    ) => {
      if (raw !== undefined || attributes === undefined) return match;
      scripts.push({
        type: scriptType(attributes),
        body: body ?? "",
      });
      return `<script${attributes}></script>`;
    },
  );
  return { markup, scripts };
}

type PageScripts = ReturnType<typeof takeScripts>["scripts"];

function readJsonLdBlocks(scripts: PageScripts): unknown[] {
  const blocks: unknown[] = [];
  for (const { type, body } of scripts) {
    if (type !== "application/ld+json") continue;
    const raw = body.trim();
    if (!raw) {
      continue;
    }
    const parsed = parseLenientJson(raw);
    if (parsed !== undefined) {
      blocks.push(parsed);
    }
  }
  return blocks;
}

function parseLenientJson(raw: string): unknown {
  // Some pages wrap the payload in an HTML comment or leave a trailing comma;
  // strip the common wrappers before giving up on the block.
  const candidates = [
    raw,
    raw.replace(/^<!--/u, "").replace(/-->$/u, "").trim(),
    raw.replace(/,\s*([}\]])/gu, "$1"),
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // try the next shape
    }
  }
  return undefined;
}

function hasType(node: JsonRecord, typeName: string): boolean {
  const type = node["@type"];
  if (typeof type === "string") {
    return type.toLowerCase() === typeName.toLowerCase();
  }
  if (Array.isArray(type)) {
    return type.some(
      (entry) =>
        typeof entry === "string" &&
        entry.toLowerCase() === typeName.toLowerCase(),
    );
  }
  return false;
}

function collectJobPostingNodes(blocks: readonly unknown[]): JsonRecord[] {
  const found: JsonRecord[] = [];
  const queue: unknown[] = [...blocks];

  while (queue.length > 0) {
    const node = queue.shift();
    if (Array.isArray(node)) {
      queue.push(...(node as unknown[]));
      continue;
    }
    if (!isRecord(node)) {
      continue;
    }
    if (hasType(node, "JobPosting")) {
      found.push(node);
      continue;
    }
    for (const key of ["@graph", "mainEntity", "itemListElement", "item"]) {
      const child = node[key];
      if (child !== undefined) {
        queue.push(child);
      }
    }
  }
  return found;
}

function readString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = collapseWhitespace(decodeHtmlEntities(value));
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (isRecord(value)) {
    return readString(value.name ?? value["@value"] ?? value.text ?? null);
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const read = readString(entry);
      if (read) {
        return read;
      }
    }
  }
  return null;
}

function readOrganizationName(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const name = readOrganizationName(entry);
      if (name) {
        return name;
      }
    }
    return null;
  }
  if (isRecord(value)) {
    return readString(value.name ?? value.legalName ?? null);
  }
  return readString(value);
}

// The display label can collapse different claims into "Remote (Argentina)".
// Keep the publisher's field names, values and arrays alongside that summary.
export function publishedWorkFacts(node: JsonRecord): JsonRecord {
  const facts: JsonRecord = {};
  for (const key of [
    "jobLocation",
    "applicantLocationRequirements",
    "jobLocationType",
    "remote",
    "isRemote",
    "workplaceType",
    "workHours",
    "timeZone",
    "travelRequirements",
  ]) {
    if (node[key] != null) facts[key] = node[key];
  }
  return facts;
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

function locationCountry(value: unknown): string | null {
  const country = readString(value);
  return country && /^[a-z]{2}$/iu.test(country)
    ? (regionNames.of(country.toUpperCase()) ?? country)
    : country;
}

function readLocation(node: JsonRecord): {
  location: string | null;
  workModeHints: string[];
} {
  const hints: string[] = [];
  const locationType = readString(node.jobLocationType);
  if (locationType && /telecommute|remote/iu.test(locationType)) {
    hints.push("remote");
  }

  const places: string[] = [];
  const jobLocation = node.jobLocation;
  const entries = Array.isArray(jobLocation) ? jobLocation : [jobLocation];
  for (const entry of entries) {
    if (!isRecord(entry)) {
      const plain = readString(entry);
      if (plain) {
        places.push(plain);
      }
      continue;
    }
    const address = isRecord(entry.address) ? entry.address : entry;
    const parts = [
      readString(address.addressLocality),
      readString(address.addressRegion),
      locationCountry(address.addressCountry),
    ].filter((part): part is string => Boolean(part));
    const label = parts.length > 0 ? parts.join(", ") : readString(entry.name);
    if (label) {
      places.push(label);
    }
  }

  // "Austin, Texas, United States" already says "United States": a broader
  // place that is contained in a more specific one adds nothing.
  const unique = [...new Set(places)].filter(
    (place, _index, all) =>
      !all.some(
        (other) =>
          other !== place && other.toLowerCase().includes(place.toLowerCase()),
      ),
  );
  // Office addresses and applicant restrictions are independent facts.
  const requirement = node.applicantLocationRequirements;
  const regions = (Array.isArray(requirement) ? requirement : [requirement])
    .map((entry) => readString(entry))
    .filter((entry): entry is string => Boolean(entry));
  if (!unique.length && hints.includes("remote")) {
    unique.push(regions.length ? `Remote (${regions.join(", ")})` : "Remote");
  } else if (regions.length) {
    unique.push(`Applicant location requirements: ${regions.join(", ")}`);
  }
  return {
    location: unique.length > 0 ? unique.join(" · ") : null,
    workModeHints: hints,
  };
}

// toLocaleString builds a formatter on every call in Electron's main process;
// a 900-site search spent about 270 ms of main's time on salary amounts.
const wholeAmount = new Intl.NumberFormat("en-US");
const fractionalAmount = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

function formatAmount(value: number): string {
  return (Number.isInteger(value) ? wholeAmount : fractionalAmount).format(
    value,
  );
}

function readSalary(node: JsonRecord): string | null {
  const salary = node.baseSalary ?? node.estimatedSalary;
  const entry: unknown = Array.isArray(salary)
    ? (salary as unknown[])[0]
    : salary;
  if (!isRecord(entry)) {
    return readString(entry);
  }
  const currency = readString(entry.currency) ?? "";
  const value = isRecord(entry.value) ? entry.value : entry;
  const toNumber = (candidate: unknown): number | null => {
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return candidate;
    }
    if (typeof candidate === "string") {
      const parsed = Number(candidate.replace(/[^0-9.]/gu, ""));
      return Number.isFinite(parsed) && candidate.trim() !== "" ? parsed : null;
    }
    return null;
  };
  const min = toNumber(value.minValue);
  const max = toNumber(value.maxValue);
  const single = toNumber(value.value);
  const unit = readString(value.unitText);
  const unitLabel = unit
    ? ({ HOUR: "hour", DAY: "day", WEEK: "week", MONTH: "month", YEAR: "year" }[
        unit.toUpperCase()
      ] ?? unit.toLowerCase())
    : null;

  let range: string | null = null;
  if (min !== null && max !== null && max !== min) {
    range = `${formatAmount(min)} – ${formatAmount(max)}`;
  } else if (min !== null || max !== null || single !== null) {
    range = formatAmount((single ?? min ?? max) as number);
  }
  if (!range) {
    return null;
  }
  return `${currency ? `${currency} ` : ""}${range}${unitLabel ? ` / ${unitLabel}` : ""}`;
}

function readIsoDate(value: unknown): string | null {
  const raw = readString(value);
  if (!raw) {
    return null;
  }
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function readEmploymentType(value: unknown): string | null {
  const raw = Array.isArray(value)
    ? value
        .map((entry) => readString(entry))
        .filter(Boolean)
        .join(", ")
    : readString(value);
  if (!raw) {
    return null;
  }
  return raw
    .split(/\s*,\s*/u)
    .map((part) =>
      part
        .toLowerCase()
        .replace(/_/gu, "-")
        .replace(/\b([a-z])/gu, (match) => match.toUpperCase()),
    )
    .join(", ");
}

function readDirectApplyUrl(node: JsonRecord): string | null {
  const url = readString(node.url) ?? null;
  const directApply = node.directApply;
  return directApply === true && url ? url : null;
}

function scoreTitleMatch(
  candidate: string | null,
  expected: string | null | undefined,
): number {
  if (!candidate || !expected) {
    return 0;
  }
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, " ")
      .trim();
  const left = normalize(candidate);
  const right = normalize(expected);
  if (left === right) {
    return 3;
  }
  if (left.includes(right) || right.includes(left)) {
    return 2;
  }
  const leftTokens = new Set(left.split(" "));
  const shared = right.split(" ").filter((token) => leftTokens.has(token));
  return shared.length >= 2 ? 1 : 0;
}

function extractJobPostingFromJsonLd(
  scripts: PageScripts,
  input: ExtractListingDetailInput,
): PublishedListingDetail | null {
  const nodes = collectJobPostingNodes(readJsonLdBlocks(scripts));
  if (nodes.length === 0) {
    return null;
  }

  // A related vacancy can have the same title and a longer description.
  // Use the landed URL when the publisher identifies this exact record, and
  // never attribute another vacancy's JSON-LD record (different URL and
  // non-matching title) to this posting.
  const pageKey = postingUrlKey(input.url);
  const ranked = nodes
    .map((node) => {
      const rawUrl = typeof node.url === "string" ? node.url.trim() : "";
      const resolvedUrl = rawUrl
        ? (URL.parse(rawUrl, input.url)?.href ?? rawUrl)
        : "";
      const samePage =
        Boolean(resolvedUrl) && postingUrlKey(resolvedUrl) === pageKey;
      const differentPage = Boolean(resolvedUrl) && !samePage;
      return {
        node,
        samePage,
        differentPage,
        score: scoreTitleMatch(readString(node.title), input.expectedTitle),
        descriptionLength: (readString(node.description) ?? "").length,
      };
    })
    .filter(
      (entry) =>
        !input.expectedTitle || !entry.differentPage || entry.score > 0,
    )
    .sort(
      (left, right) =>
        Number(right.samePage) - Number(left.samePage) ||
        Number(left.differentPage) - Number(right.differentPage) ||
        right.score - left.score ||
        right.descriptionLength - left.descriptionLength,
    );
  const node = ranked[0]?.node;
  if (!node) {
    return null;
  }

  // The visible page may supply the entire description while only the
  // structured record carries the employer, dates or location restrictions.
  const description = htmlToPlainText(
    typeof node.description === "string" ? node.description : "",
  );
  const { location, workModeHints } = readLocation(node);
  const postedAtText = readString(node.datePosted);
  const postedAt = publicationDate(postedAtText);

  return {
    method: "json_ld",
    title: readString(node.title),
    company: readOrganizationName(node.hiringOrganization),
    location,
    publishedWorkFacts: publishedWorkFacts(node),
    description,
    descriptionSourceLength: description.length,
    descriptionLikelyTruncated: false,
    salaryText: readSalary(node),
    employmentType: readEmploymentType(node.employmentType),
    postedAt,
    ...(!postedAt && postedAtText ? { postedAtText } : {}),
    validThrough: readIsoDate(node.validThrough),
    workModeHints: [...new Set(workModeHints)],
    directApplyUrl: readDirectApplyUrl(node),
  };
}

// ---------------------------------------------------------------------------
// Page text for the model
// ---------------------------------------------------------------------------

/**
 * The readable text of a listing page with no JobPosting record, for the
 * model to read (ADR 0041). This only converts markup to text: scripts and
 * styles go, all body sections stay available, and the page title and site name lead so the model knows whose page it
 * is. Deciding what the posting says is the model's job, not this function's.
 */
export function listingPageText(html: string): string {
  // One read checks a page for a bot wall, a sign-in wall and a closed notice,
  // each from this text; converting a large page once spares a burst of
  // page-sized strings per listing during a search.
  const known = recentPageText.find((entry) => entry.html === html);
  if (known) return known.text;
  const text = convertListingPageText(html);
  recentPageText.unshift({ html, text });
  recentPageText.length = Math.min(recentPageText.length, RECENT_PAGE_TEXT);
  return text;
}

/** About as many pages as a search reads at once. */
const RECENT_PAGE_TEXT = 8;
const recentPageText: { html: string; text: string }[] = [];

const NON_TEXT_HTML_TAGS = new Set([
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

const CHROME_HTML_TAGS = new Set(["nav", "aside", "footer"]);

const BLOCK_HTML_TAGS = new Set([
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

function isElementNode(node: Tree.Node): node is Tree.Element {
  return "tagName" in node && typeof node.tagName === "string";
}

function isTextNode(node: Tree.Node): node is Tree.TextNode {
  return node.nodeName === "#text" && "value" in node;
}

function childNodesOf(node: Tree.Node): readonly Tree.Node[] {
  return "childNodes" in node && Array.isArray(node.childNodes)
    ? node.childNodes
    : [];
}

function elementAttr(element: Tree.Element, name: string): string | null {
  const lower = name.toLowerCase();
  const attr = element.attrs.find((entry) => entry.name.toLowerCase() === lower);
  return attr ? attr.value : null;
}

function hasElementAttr(element: Tree.Element, name: string): boolean {
  const lower = name.toLowerCase();
  return element.attrs.some((entry) => entry.name.toLowerCase() === lower);
}

function findFirstElement(
  root: Tree.Node,
  predicate: (el: Tree.Element) => boolean,
  skipNonText = true,
): Tree.Element | null {
  const stack: Tree.Node[] = [...childNodesOf(root)].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || !isElementNode(node)) continue;
    const tag = node.tagName.toLowerCase();
    if (skipNonText && NON_TEXT_HTML_TAGS.has(tag)) continue;
    if (predicate(node)) return node;
    const children = childNodesOf(node);
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) stack.push(child);
    }
  }
  return null;
}

function renderHtmlNodeText(
  root: Tree.Node,
  { stripPageChrome = false, parseEmbeddedHtmlInText = false } = {},
): string {
  const parts: string[] = [];
  const walk = (node: Tree.Node, embeddedDepth = 0): void => {
    if (isTextNode(node)) {
      if (
        parseEmbeddedHtmlInText &&
        embeddedDepth === 0 &&
        /<[a-z!/]/iu.test(node.value)
      ) {
        const embedded = parseFragment(node.value);
        walk(embedded, 1);
      } else {
        parts.push(node.value);
      }
      return;
    }
    if (isElementNode(node)) {
      const tag = node.tagName.toLowerCase();
      if (NON_TEXT_HTML_TAGS.has(tag)) return;
      if (
        stripPageChrome &&
        (CHROME_HTML_TAGS.has(tag) ||
          (tag === "dialog" && !hasElementAttr(node, "open")))
      ) {
        return;
      }
      if (tag === "br") {
        parts.push("\n");
        return;
      }
      if (tag === "li") {
        parts.push("\n• ");
        for (const child of childNodesOf(node)) walk(child, embeddedDepth);
        parts.push("\n\n");
        return;
      }
      if (tag === "td" || tag === "th") {
        parts.push(" ");
        for (const child of childNodesOf(node)) walk(child, embeddedDepth);
        parts.push(" ");
        return;
      }
      const isBlock = BLOCK_HTML_TAGS.has(tag);
      if (isBlock) {
        parts.push("\n");
      } else {
        parts.push(" ");
      }
      for (const child of childNodesOf(node)) walk(child, embeddedDepth);
      if (isBlock) {
        parts.push("\n\n");
      } else {
        parts.push(" ");
      }
      return;
    }
    for (const child of childNodesOf(node)) walk(child, embeddedDepth);
  };
  walk(root);
  return normalizePlainText(parts.join(""));
}

function normalizePlainText(value: string): string {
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

function convertListingPageText(html: string): string {
  const document = parse(html);
  const titleNode = findFirstElement(
    document,
    (el) => el.tagName.toLowerCase() === "title",
  );
  const title = titleNode ? collapseWhitespace(renderHtmlNodeText(titleNode)) : "";
  const siteName = readMetaContent(document, "og:site_name");
  const bodyNode = findFirstElement(
    document,
    (el) => el.tagName.toLowerCase() === "body",
  );
  const text = [
    title ? `Page title: ${title}` : null,
    siteName ? `Site name: ${siteName}` : null,
    renderHtmlNodeText(bodyNode ?? document),
  ]
    .filter(Boolean)
    .join("\n\n");
  return text;
}

function readMetaContent(
  document: Tree.Document,
  property: string,
): string | null {
  const target = property.toLowerCase();
  const metaNode = findFirstElement(document, (el) => {
    if (el.tagName.toLowerCase() !== "meta") return false;
    const prop = elementAttr(el, "property")?.toLowerCase();
    const name = elementAttr(el, "name")?.toLowerCase();
    return prop === target || name === target;
  });
  const content = metaNode ? elementAttr(metaNode, "content") : null;
  if (!content) return null;
  const value = collapseWhitespace(content);
  return value || null;
}

// ---------------------------------------------------------------------------
// HTML → text
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  eacute: "é",
  egrave: "è",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
  aacute: "á",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  agrave: "à",
  ccedil: "ç",
  ntilde: "ñ",
  aring: "å",
  oslash: "ø",
  szlig: "ß",
  laquo: "«",
  raquo: "»",
  sbquo: "‚",
  bdquo: "„",
  dagger: "†",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  shy: "",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
};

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
const HTML_MARKUP_PATTERN = /<\/?[a-z][^>]*>/i;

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
function dropUndecodableCharacters(value: string): string {
  return value
    .replace(UNDECODABLE_TEXT_PATTERN, "")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/^[\s,;:•·|–—-]+/u, "")
    .replace(/[\s,;:•·|–—-]+$/u, "");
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

const HTML5_C1_REPLACEMENTS: Readonly<Record<number, number>> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

const HTML5_NAMED_ENTITIES: ReadonlyMap<string, string> = new Map<
  string,
  string
>([
  // Core XML/HTML entities (case-sensitive per HTML5)
  ["amp", "&"],
  ["AMP", "&"],
  ["lt", "<"],
  ["LT", "<"],
  ["gt", ">"],
  ["GT", ">"],
  ["quot", '"'],
  ["QUOT", '"'],
  ["apos", "'"],
  ["nbsp", "\u00a0"],
  ["NonBreakingSpace", "\u00a0"],
  // Spaces, joiners, directional marks
  ["ensp", "\u2002"],
  ["emsp", "\u2003"],
  ["thinsp", "\u2009"],
  ["hairsp", "\u200a"],
  ["numsp", "\u2007"],
  ["puncsp", "\u2008"],
  ["zwnj", "\u200c"],
  ["zwj", "\u200d"],
  ["lrm", "\u200e"],
  ["rlm", "\u200f"],
  ["shy", "\u00ad"],
  // Typographic punctuation & symbols
  ["ndash", "–"],
  ["mdash", "—"],
  ["horbar", "―"],
  ["hellip", "…"],
  ["mldr", "…"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["sbquo", "‚"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["bdquo", "„"],
  ["laquo", "«"],
  ["raquo", "»"],
  ["lsaquo", "‹"],
  ["rsaquo", "›"],
  ["bull", "•"],
  ["bullet", "•"],
  ["middot", "·"],
  ["centerdot", "·"],
  ["dagger", "†"],
  ["Dagger", "‡"],
  ["permil", "‰"],
  ["prime", "′"],
  ["Prime", "″"],
  ["oline", "‾"],
  ["frasl", "⁄"],
  ["copy", "©"],
  ["COPY", "©"],
  ["reg", "®"],
  ["REG", "®"],
  ["trade", "™"],
  ["TRADE", "™"],
  ["sect", "§"],
  ["para", "¶"],
  ["iexcl", "¡"],
  ["iquest", "¿"],
  ["brvbar", "¦"],
  ["uml", "¨"],
  ["macr", "¯"],
  ["acute", "´"],
  ["cedil", "¸"],
  ["not", "¬"],
  ["ordf", "ª"],
  ["ordm", "º"],
  ["deg", "°"],
  ["micro", "µ"],
  ["sup1", "¹"],
  ["sup2", "²"],
  ["sup3", "³"],
  ["frac14", "¼"],
  ["frac12", "½"],
  ["frac34", "¾"],
  // Currencies
  ["euro", "€"],
  ["pound", "£"],
  ["yen", "¥"],
  ["cent", "¢"],
  ["curren", "¤"],
  // Math, arrows, cards, common symbols
  ["minus", "−"],
  ["plusmn", "±"],
  ["pm", "±"],
  ["times", "×"],
  ["divide", "÷"],
  ["div", "÷"],
  ["lowast", "∗"],
  ["radic", "√"],
  ["infin", "∞"],
  ["ne", "≠"],
  ["le", "≤"],
  ["ge", "≥"],
  ["asymp", "≈"],
  ["approx", "≈"],
  ["equiv", "≡"],
  ["larr", "←"],
  ["uarr", "↑"],
  ["rarr", "→"],
  ["darr", "↓"],
  ["harr", "↔"],
  ["crarr", "↵"],
  ["lArr", "⇐"],
  ["uArr", "⇑"],
  ["rArr", "⇒"],
  ["dArr", "⇓"],
  ["hArr", "⇔"],
  ["check", "✓"],
  ["checkmark", "✓"],
  ["cross", "✗"],
  ["star", "☆"],
  ["starf", "★"],
  ["spades", "♠"],
  ["clubs", "♣"],
  ["hearts", "♥"],
  ["diams", "♦"],
  // Latin-1 & Latin Extended-A letters
  ["Agrave", "À"],
  ["Aacute", "Á"],
  ["Acirc", "Â"],
  ["Atilde", "Ã"],
  ["Auml", "Ä"],
  ["Aring", "Å"],
  ["AElig", "Æ"],
  ["Ccedil", "Ç"],
  ["Egrave", "È"],
  ["Eacute", "É"],
  ["Ecirc", "Ê"],
  ["Euml", "Ë"],
  ["Igrave", "Ì"],
  ["Iacute", "Í"],
  ["Icirc", "Î"],
  ["Iuml", "Ï"],
  ["ETH", "Ð"],
  ["Ntilde", "Ñ"],
  ["Ograve", "Ò"],
  ["Oacute", "Ó"],
  ["Ocirc", "Ô"],
  ["Otilde", "Õ"],
  ["Ouml", "Ö"],
  ["Oslash", "Ø"],
  ["Ugrave", "Ù"],
  ["Uacute", "Ú"],
  ["Ucirc", "Û"],
  ["Uuml", "Ü"],
  ["Yacute", "Ý"],
  ["THORN", "Þ"],
  ["szlig", "ß"],
  ["agrave", "à"],
  ["aacute", "á"],
  ["acirc", "â"],
  ["atilde", "ã"],
  ["auml", "ä"],
  ["aring", "å"],
  ["aelig", "æ"],
  ["ccedil", "ç"],
  ["egrave", "è"],
  ["eacute", "é"],
  ["ecirc", "ê"],
  ["euml", "ë"],
  ["igrave", "ì"],
  ["iacute", "í"],
  ["icirc", "î"],
  ["iuml", "ï"],
  ["eth", "ð"],
  ["ntilde", "ñ"],
  ["ograve", "ò"],
  ["oacute", "ó"],
  ["ocirc", "ô"],
  ["otilde", "õ"],
  ["ouml", "ö"],
  ["oslash", "ø"],
  ["ugrave", "ù"],
  ["uacute", "ú"],
  ["ucirc", "û"],
  ["uuml", "ü"],
  ["yacute", "ý"],
  ["thorn", "þ"],
  ["yuml", "ÿ"],
  ["OElig", "Œ"],
  ["oelig", "œ"],
  ["Scaron", "Š"],
  ["scaron", "š"],
  ["Yuml", "Ÿ"],
  ["fnof", "ƒ"],
  ["circ", "ˆ"],
  ["tilde", "˜"],
]);

const TAG_BLOCK = 1;
const TAG_NON_TEXT = 2;
const TAG_CHROME = 4;
const TAG_VOID = 8;
const TAG_RAW_SKIP = 16;
const TAG_RAW_ALL = 32;
const TAG_RCDATA = 64;
const TAG_P_CLOSING = 128;

const HTML_TAG_FLAGS: ReadonlyMap<string, number> = (() => {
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
const EMBEDDED_HTML_TAG_RE = /<[a-z!/]/iu;

let lastTagSelfClosing = false;
let lastTagHasOpenAttr = false;

function readLowerTagName(html: string, start: number, end: number): string {
  for (let i = start; i < end; i++) {
    const c = html.charCodeAt(i);
    if (c >= 65 && c <= 90) {
      return html.slice(start, end).toLowerCase();
    }
  }
  return html.slice(start, end);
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

function decodeHtmlEntitiesSinglePass(text: string): string {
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

function isAsciiAlpha(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isHtmlSpace(code: number): boolean {
  return (
    code === 32 || code === 9 || code === 10 || code === 12 || code === 13
  );
}

function scanTagNameEnd(html: string, start: number): number {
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

function scanTagClose(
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

function findRawTextClose(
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
    emitScannedTextRun(html, 0, len, stripPageChrome, embeddedDepth, false, parts);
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

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** Link labels and destinations are page data; the model selects the route. */
export function listingPageLinks(
  html: string,
  baseUrl: string,
): Array<{ label: string; url: string }> {
  return listingPageEvidence(parse(html), baseUrl).links;
}

/** A client-rendered vacancy can publish its text in the document head before the body loads. */
export function readListingPublication(input: ExtractListingDetailInput) {
  if (!input.html) return { links: [], descriptions: [], structured: null };
  const { markup, scripts } = takeScripts(input.html);
  return {
    ...listingPageEvidence(parse(markup), input.url),
    structured: extractJobPostingFromJsonLd(scripts, input),
  };
}

export function listingPageEvidence(document: Tree.Node, baseUrl: string) {
  const links: Array<{ label: string; url: string }> = [];
  const descriptions = new Set<string>();
  const seen = new Set<string>();
  const visit = (node: Tree.Node): void => {
    if (isElementNode(node)) {
      const tag = node.tagName.toLowerCase();
      if (NON_TEXT_HTML_TAGS.has(tag)) return;
      if (tag === "meta") {
        const field = (
          elementAttr(node, "property") ?? elementAttr(node, "name")
        )?.toLowerCase();
        if (
          field === "description" ||
          field === "og:description" ||
          field === "twitter:description"
        ) {
          const content = elementAttr(node, "content")?.trim();
          if (content) descriptions.add(content);
        }
      }
      if (tag === "a") {
        const href = elementAttr(node, "href")?.trim();
        if (href && !href.startsWith("#")) {
          try {
            const url = new URL(href, baseUrl);
            if (
              (url.protocol === "http:" || url.protocol === "https:") &&
              !/\.(?:avif|gif|ico|jpe?g|png|svg|webp|css|js|mjs|woff2?|ttf|eot|mp[34]|webm)(?:$)/iu.test(
                url.pathname,
              ) &&
              !seen.has(url.toString())
            ) {
              seen.add(url.toString());
              const label =
                collapseWhitespace(renderHtmlNodeText(node)) ||
                collapseWhitespace(elementAttr(node, "aria-label") ?? "");
              links.push({ label, url: url.toString() });
            }
          } catch {
            /* An invalid destination cannot be handed to the model. */
          }
        }
      }
    }
    for (const child of childNodesOf(node)) visit(child);
  };
  visit(document);
  return { links, descriptions: [...descriptions] };
}
