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
  return value
    .replace(/\u00a0/gu, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/gu, " ").trim())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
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
  const tree = /<(?:!doctype|html|head|body)\b/iu.test(html)
    ? parse(html)
    : parseFragment(html);
  return renderHtmlNodeText(tree, {
    stripPageChrome,
    parseEmbeddedHtmlInText: true,
  });
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** Link labels and destinations are page data; the model selects the route. */
export function listingPageLinks(
  html: string,
  baseUrl: string,
): Array<{ label: string; url: string }> {
  return listingPageEvidence(html, baseUrl).links;
}

/** A client-rendered vacancy can publish its text in the document head before the body loads. */
export function readListingPublication(input: ExtractListingDetailInput) {
  if (!input.html) return { links: [], descriptions: [], structured: null };
  const { markup, scripts } = takeScripts(input.html);
  return {
    ...listingPageEvidence(markup, input.url),
    structured: extractJobPostingFromJsonLd(scripts, input),
  };
}

function listingPageEvidence(html: string, baseUrl: string) {
  const links: Array<{ label: string; url: string }> = [];
  const descriptions = new Set<string>();
  const seen = new Set<string>();
  const document = parse(html);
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
