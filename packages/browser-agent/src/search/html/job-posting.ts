import { parseFragment } from "parse5";
import type {
  ExtractedListingDetail,
  ExtractListingDetailInput,
} from "@nestor/contracts";
import { postingUrlKey } from "../shared/known-postings";
import { htmlToPlainText } from "./html-to-text";
import {
  type JsonRecord,
  isRecord,
  readString,
  readOrganizationName,
  publishedWorkFacts,
  readLocation,
  readSalary,
  readIsoDate,
  readEmploymentType,
  readDirectApplyUrl,
} from "./job-posting-facts";
import { isElementNode, elementAttr } from "./listing-page-text";
import { publicationDate } from "../shared/posting-dates";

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

export function extractJobPostingFromJsonLd(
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
