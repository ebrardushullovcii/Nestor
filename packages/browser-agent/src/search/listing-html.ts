import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import type { ListingCard } from "@nestor/contracts";
import { fingerprint } from "./fingerprint";
import {
  htmlToPlainText,
  listingPageEvidence,
  publishedWorkFacts,
  scriptType,
  takeScripts,
} from "./listing-detail-extraction";
import { publicationDate } from "./posting-date";
import { parseRelativePostingDate } from "./pagination-exhaustion";
import {
  classifyVacancyHref,
  sameCanonicalPortalUrl,
  deduplicatePortalUrls,
  extractHeadinglessVacancyCard,
} from "./listing-html-cards";

export { fingerprint };

type Node = Tree.Node;
type Element = Tree.Element;
const ignored = new Set([
  "script",
  "style",
  "link",
  "meta",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "dialog",
  "template",
  "noscript",
  "svg",
  "canvas",
  "object",
  "embed",
  "audio",
  "video",
]);
const blocks = new Set([
  "p",
  "div",
  "section",
  "article",
  "main",
  "li",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
  "br",
]);

const element = (node: Node): node is Element => "tagName" in node;
const attr = (node: Element, key: string): string =>
  node.attrs.find((a) => a.name === key)?.value ?? "";
function descendants(node: Node): Element[] {
  const result: Element[] = [],
    pending: Node[] = [];
  const pushChildren = (parent: Node) => {
    if (!("childNodes" in parent)) return;
    for (let i = parent.childNodes.length - 1; i >= 0; i--) {
      const child = parent.childNodes[i];
      if (child && element(child)) pending.push(child);
    }
  };
  pushChildren(node);
  while (pending.length) {
    const child = pending.pop()!;
    if (element(child)) result.push(child);
    pushChildren(child);
  }
  return result;
}
function textOf(node: Node, separator = ""): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  if (!element(node) && !("childNodes" in node)) return "";
  if (element(node) && (ignoredElement(node) || node.tagName === "iframe"))
    return "";
  if (element(node) && node.tagName === "img") return attr(node, "alt");
  const text =
    "childNodes" in node
      ? node.childNodes.map((child) => textOf(child, separator)).join(separator)
      : "";
  return element(node) && blocks.has(node.tagName) ? `\n${text}\n` : text;
}
const clean = (value: string): string =>
  value
    .replace(/[\t \f\r]+/gu, " ")
    .replace(/ *\n */gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
const text = (node: Node): string => clean(textOf(node));
function ignoredElement(node: Element, excludeForms = true, includeHeader = false): boolean {
  const role = attr(node, "role");
  const skipTag = ignored.has(node.tagName) && (node.tagName !== "form" || excludeForms);
  return (
    (skipTag && !(includeHeader && node.tagName === "header")) ||
    (role === "banner" && !includeHeader) ||
    ["navigation", "contentinfo", "complementary", "dialog"].includes(role) ||
    node.attrs.some((a) => a.name === "hidden") ||
    attr(node, "aria-hidden") === "true" ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu.test(
      attr(node, "style"),
    )
  );
}

function excluded(node: Element, excludeForms = true, includeHeader = false): boolean {
  for (
    let parent: Node | undefined = node;
    parent;
    parent =
      "parentNode" in parent ? (parent.parentNode ?? undefined) : undefined
  ) {
    if (element(parent) && ignoredElement(parent, excludeForms, includeHeader)) return true;
  }
  return false;
}

/** A login widget or script on a public page is not an access wall. */
export function listingSignInRequired(html: string): boolean {
  // Without a password field there is no sign-in form; most pages skip the parse.
  if (!/password|&#/iu.test(html)) return false;
  const nodes = descendants(parse(html));
  if (
    !nodes.some(
      (node) =>
        node.tagName === "input" &&
        attr(node, "type") === "password" &&
        !excluded(node, false),
    )
  )
    return false;
  const heading = nodes.find((node) => node.tagName === "h1");
  const body =
    nodes.find((node) => node.tagName === "main") ??
    nodes.find((node) => node.tagName === "body");
  return (
    /^(?:sign in|log in|login|authenticate|verify your)/iu.test(
      heading ? text(heading) : "",
    ) || Boolean(body && text(body).length < 1800)
  );
}

/** Read literal JSON arrays, never execute a site's JavaScript. */
function embeddedJobs(script: string): Record<string, unknown>[] {
  const jobs: Record<string, unknown>[] = [];
  for (const match of script.matchAll(
    /\b(?:const|var|let)\s+[\w$]+\s*=\s*(?=\[)/gu,
  )) {
    const start = match.index + match[0].length;
    let depth = 0,
      quoted = false,
      escaped = false;
    for (let at = start; at < script.length; at++) {
      const c = script[at];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "[") depth++;
      else if (c === "]" && --depth === 0) {
        try {
          const rows: unknown = JSON.parse(script.slice(start, at + 1));
          if (Array.isArray(rows))
            for (const row of rows)
              if (
                row &&
                typeof row === "object" &&
                "title" in row &&
                ("internal_job_id" in row ||
                  "employmentType" in row ||
                  "openings" in row)
              )
                jobs.push(row as Record<string, unknown>);
        } catch {
          /* Non-JSON application code needs the browser. */
        }
        break;
      }
    }
  }
  return jobs;
}
function link(node: Element, base: string): string | null {
  try {
    const url = new URL(attr(node, "href"), base);
    return /^https?:$/u.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function urlAttr(
  node: Element,
  key: "href" | "src",
  base: string,
): string | null {
  const raw = attr(node, key).trim();
  if (!raw) return null;
  try {
    const resolved = new URL(raw, base);
    return /^https?:$/u.test(resolved.protocol) ? resolved.href : null;
  } catch {
    return null;
  }
}

/**
 * A link to a section of this same page, such as `#positions`, leads to the
 * listings already on it, never to another index. A `#/` or `#!` route is
 * another page of a client-routed site.
 */
function samePageAnchor(href: string, page: string): boolean {
  const target = URL.parse(href);
  const current = URL.parse(page);
  if (!target || !current || !target.hash) return false;
  if (target.hash.startsWith("#/") || target.hash.startsWith("#!"))
    return false;
  target.hash = "";
  current.hash = "";
  return target.href === current.href;
}

function inventoryDocument(html: string) {
  const { markup, scripts } = takeScripts(html);
  return { nodes: descendants(parse(markup)), scripts };
}

// Plain links often sit beside the dates and locations in a repeated row.
// Read the row containing this link, without combining adjacent rows or
// assigning any meaning to their text.
function linkContext(
  node: Element,
  neighbor: Element | undefined,
  linkParents: Set<Node>,
): string {
  let current = node;
  let single = node;
  const headings: string[] = [];
  while (current.parentNode && element(current.parentNode)) {
    if (
      ["li", "article", "tr"].includes(current.tagName) ||
      (neighbor && current.parentNode === neighbor.parentNode)
    ) {
      return clean(textOf(current, " "));
    }
    const parent = current.parentNode;
    if (["main", "body", "section"].includes(parent.tagName)) break;
    // For a standalone action, preserve its surrounding block and enclosing
    // headings without pulling in text from other destinations.
    if (
      single === current &&
      !parent.childNodes.some(
        (child) => child !== current && linkParents.has(child),
      )
    ) {
      single = parent;
    } else {
      for (const sibling of parent.childNodes) {
        if (sibling === current) break;
        if (
          element(sibling) &&
          /^h[1-6]$/u.test(sibling.tagName) &&
          !linkParents.has(sibling)
        )
          headings.unshift(text(sibling));
      }
    }
    current = parent;
    neighbor =
      neighbor?.parentNode && element(neighbor.parentNode)
        ? neighbor.parentNode
        : undefined;
  }
  return clean([...headings, textOf(single, " ")].join("\n"));
}

/** Research sees the inventory and the other observed destinations separately.
 * A repeated link, frame or control alone says nothing about vacancy status. */
export function readSourcePageHtml(html: string, url: string) {
  const document = inventoryDocument(html);
  const inventory = readInventoryDocument(
    document,
    html,
    url,
    { id: "probe", label: url },
    Date.now(),
  );
  const groups = new Map<string, Element[]>();
  const linkParents = new Set<Node>();
  const controls: string[] = [];
  const navigation: {
    url: string;
    label: string;
    frame: boolean;
    context?: string;
  }[] = [];
  for (const node of document.nodes) {
    if (!["a", "iframe", "option", "button"].includes(node.tagName)) continue;
    if (excluded(node)) {
      // A site's navigation may be the only link out to the hiring board.
      // Keep it apart from the main content and never read hidden menus.
      if (
        node.tagName !== "a" ||
        !attr(node, "href").trim() ||
        attr(node, "href").trim().startsWith("#")
      )
        continue;
      let parent: Node | null = node;
      while (parent && element(parent) && !isHiddenOrNoiseNode(parent))
        parent = parent.parentNode;
      if (parent && element(parent)) continue;
      const href = link(node, url);
      if (href && href !== url)
        navigation.push({
          url: href,
          label: text(node) || attr(node, "aria-label"),
          frame: false,
        });
      continue;
    }
    if (node.tagName === "option" || node.tagName === "button") {
      const label = text(node);
      if (label) controls.push(label);
      continue;
    }
    const path = [node.tagName, attr(node, "class")];
    linkParents.add(node);
    for (let p = node.parentNode; p && element(p); p = p.parentNode) {
      linkParents.add(p);
      path.push(p.tagName);
    }
    const key = JSON.stringify(path);
    const group = groups.get(key) ?? [];
    group.push(node);
    groups.set(key, group);
  }
  // Show examples from different link structures before repeating one layout.
  const links = [...groups.values()]
    .sort((a, b) => b.length - a.length)
    .flatMap((group) =>
      group.flatMap((node, index) => {
        const frame = node.tagName === "iframe";
        const raw = attr(node, frame ? "src" : "href").trim();
        if (!raw || raw.startsWith("#")) return [];
        const href = URL.parse(raw, url)?.href;
        if (!href || href === url) return [];
        const label =
          text(node) || attr(node, "aria-label") || attr(node, "title");
        const context = linkContext(
          node,
          group[index + 1] ?? group[index - 1],
          linkParents,
        );
        return [
          {
            url: href,
            label,
            frame,
            index,
            ...(context && context !== label ? { context } : {}),
          },
        ];
      }),
    )
    .sort(
      (a, b) => a.index - b.index || Number(!!b.context) - Number(!!a.context),
    );
  return {
    inventory,
    links: [...links, ...navigation],
    controls: [...new Set(controls)],
  };
}

/** Standard HTML semantics only; observed links, never synthesized board routes. */
export function readInventoryHtml(
  html: string,
  url: string,
  source: { id: string; label: string },
  referenceMs = Date.now(),
) {
  return readInventoryDocument(
    inventoryDocument(html),
    html,
    url,
    source,
    referenceMs,
  );
}

const normalizePortalLabel = (raw: string): string =>
  raw
    .trim()
    .replace(/[\s→↗›»]+$/gu, "")
    .replace(/\s*\(\s*\d+\s*\)\s*$/u, "")
    .trim();

const PORTAL_LINK_LABEL =
  /^(?:(?:view|see|explore|browse|search|find|check out)\s+)?(?:(?:all|our|current|available|open)\s+)*(?:\d+\s+)?(?:open\s+)?(?:jobs|roles|positions|openings|opportunities|vacancies)(?:\s+(?:here|now|at\b.*))?$/iu;

function readInventoryDocument(
  { nodes, scripts }: ReturnType<typeof inventoryDocument>,
  html: string,
  url: string,
  source: { id: string; label: string },
  referenceMs: number,
): {
  cards: ListingCard[];
  next: string[];
  portals: string[];
  /** Index pages of this site that hold more vacancy cards, such as categories. */
  directories: string[];
  /** Observed directory labels paired with their URLs for goal-aware selection. */
  directoryEntries: Array<{ url: string; label: string }>;
  /** For each card wrapped inside one or more directory sections, the containing directory URLs. */
  cardDirectories: Map<string, string[]>;
  /** Observed iframe/link destinations on 0-card pages so the caller can recognize embedded public feeds. */
  embeddedUrls: string[];
  needsInteraction: boolean;
  /** Published vacancy records on this index that carry no address of their own. */
  unlinked: number;
} {
  const cards = new Map<string, ListingCard>();
  const postedAtObservedAt = new Date(referenceMs).toISOString();
  const inventoryEvidence = new Map<string, Set<string>>();
  const addEvidence = (href: string, line: string) => {
    const lines = inventoryEvidence.get(href) ?? new Set<string>();
    lines.add(line);
    inventoryEvidence.set(href, lines);
  };
  const published: Record<string, unknown>[] = [];
  for (const script of scripts) {
    for (const job of embeddedJobs(script.body)) {
      const address =
        job.absolute_url ?? job.jobUrl ?? job.hostedUrl ?? job.href;
      if (typeof job.title !== "string" || typeof address !== "string")
        continue;
      let href: string;
      try {
        href = new URL(address, url).href;
      } catch {
        continue;
      }
      if (!/^https?:/u.test(href)) continue;
      const listingText = cleanListingText(
        htmlToPlainText(
          typeof job.content === "string"
            ? job.content
            : typeof job.description === "string"
              ? job.description
              : "",
        ),
      );
      const workFacts = JSON.stringify({
        ...publishedWorkFacts(job),
        location: job.location,
        locations: job.locations,
        secondaryLocations: job.secondaryLocations,
      });
      if (workFacts !== "{}")
        addEvidence(href, `Embedded listing: ${workFacts}`);
      if (!listingText) continue;
      cards.set(href, {
        url: href,
        title: job.title,
        text: [job.title, ...(inventoryEvidence.get(href) ?? [])].join("\n\n"),
        listingText,
        postedAtObservedAt,
        sourceId: source.id,
        sourceLabel: source.label,
        cardFingerprint: fingerprint(job.title.trim().toLowerCase()),
        sourceJobId:
          typeof job.id === "string" || typeof job.id === "number"
            ? String(job.id)
            : href,
      });
    }
  }
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if ([record["@type"]].flat().includes("JobPosting")) published.push(record);
    Object.values(record).forEach(visit);
  };
  for (const script of scripts.filter(
    (script) => script.type === "application/ld+json",
  )) {
    try {
      visit(JSON.parse(script.body));
    } catch {
      /* Malformed published data does not prevent visible-card reading. */
    }
  }
  let unlinked = 0;
  const publishedCards = new Map<string, ListingCard>();
  for (const job of published) {
    if (typeof job.title !== "string") continue;
    // Only a page's one record is the page itself. Several records without
    // their own addresses are vacancies this reader cannot link.
    if (typeof job.url !== "string" && published.length > 1) {
      unlinked++;
      continue;
    }
    let href: string;
    try {
      href = new URL(typeof job.url === "string" ? job.url : url, url).href;
    } catch {
      continue;
    }
    if (!/^https?:/u.test(href)) continue;
    // Keep the work fields on their own attributed metadata line so a repeat
    // read can retain a changed restriction even when the duties are identical.
    const workFacts = publishedWorkFacts(job);
    const otherFacts = { ...job };
    if (Object.keys(workFacts).length) {
      addEvidence(href, `Inventory JobPosting: ${JSON.stringify(workFacts)}`);
      for (const key of Object.keys(workFacts)) delete otherFacts[key];
    }
    addEvidence(href, `Published JobPosting:\n${JSON.stringify(otherFacts)}`);
    const identifier =
      job.identifier && typeof job.identifier === "object"
        ? (job.identifier as Record<string, unknown>).value
        : job.identifier;
    const label = typeof job.datePosted === "string" ? job.datePosted : "";
    const datePosted = publicationDate(label);
    const card: ListingCard = {
      url: href,
      title: job.title,
      text: [...inventoryEvidence.get(href)!].join("\n\n"),
      cardFingerprint: fingerprint(job.title.trim().toLowerCase()),
      sourceId: source.id,
      sourceLabel: source.label,
      postedAtObservedAt,
      ...(datePosted
        ? { postedAt: datePosted }
        : label
          ? { postedAtText: label }
          : {}),
      ...(typeof identifier === "string" || typeof identifier === "number"
        ? { sourceJobId: String(identifier) }
        : {}),
      ...(published.length === 1 &&
      (href === url || readListingHtml(html, job.title).detailHeading)
        ? { listingPage: { html, finalUrl: url } }
        : {}),
    };
    publishedCards.set(href, card);
    cards.set(href, card);
  }
  const candidates: {
    node: Element;
    href: string;
    title: string;
    inside: Set<Node>;
  }[] = [];
  const headinglessHelpers = { attr, descendants, excluded, link, text };
  for (const node of nodes) {
    if (excluded(node)) continue;
    if (
      !(
        node.tagName === "article" ||
        node.tagName === "li" ||
        node.tagName === "tr" ||
        node.tagName === "a" ||
        attr(node, "role") === "listitem"
      )
    )
      continue;
    const children = descendants(node);
    // Skip layout/wrapper table rows that contain nested table rows.
    if (
      node.tagName === "tr" &&
      children.some((child) => child.tagName === "tr")
    )
      continue;
    const heading = children.find((child) => /^h[1-6]$/u.test(child.tagName));
    let anchor: Element | undefined;
    let href: string | null = null;
    let title = "";
    let headinglessLocationHint: string | undefined;
    if (heading) {
      anchor =
        node.tagName === "a"
          ? node
          : descendants(heading).find((child) => child.tagName === "a");
      if (!anchor && node.tagName === "tr") {
        // Common table-row card shape: <tr><td><a href="/jobs/123"><h2>Role</h2></a></td>...</tr>
        // Walk up from heading within the same <tr> to see if an enclosing <a> wraps the heading.
        let parent = heading.parentNode;
        while (parent && parent !== node) {
          if (
            "tagName" in parent &&
            typeof parent.tagName === "string" &&
            parent.tagName === "a"
          ) {
            anchor = parent;
            break;
          }
          parent = "parentNode" in parent ? parent.parentNode : null;
        }
      }
      if (
        !anchor &&
        node.tagName !== "a" &&
        !(
          node.tagName === "article" &&
          children.some((child) => child.tagName === "section")
        )
      ) {
        // Common direct-employer card shape: <li><h3>Role</h3><span>Location</span><a href="/jobs/123">Apply</a></li>
        // Require a real vacancy URL (never a generic index/portal link like `/careers/jobs`).
        const vacancyAnchors = children.flatMap((child) => {
          if (child.tagName !== "a" || excluded(child)) return [];
          const candidateHref = link(child, url);
          if (
            !candidateHref ||
            candidateHref === url ||
            samePageAnchor(candidateHref, url)
          ) {
            return [];
          }
          if (PORTAL_LINK_LABEL.test(normalizePortalLabel(text(child)))) {
            return [];
          }
          if (!classifyVacancyHref(candidateHref, url)) {
            return [];
          }
          return [{ child, href: candidateHref }];
        });
        const uniqueHrefs = new Set(vacancyAnchors.map((entry) => entry.href));
        if (uniqueHrefs.size === 1) {
          anchor = vacancyAnchors[0]?.child;
        }
      }
      if (!anchor) continue;
      href = link(anchor, url);
      // Avoid treating an enclosing <a> as a separate card when a richer
      // <tr>/<li>/<article> already captured the exact same posting URL.
      if (
        node.tagName === "a" &&
        href &&
        candidates.some(
          (prior) => prior.inside.has(node) && prior.href === href,
        )
      ) {
        continue;
      }
      title = text(heading);
      const body = text(node);
      const hrefClass = href ? classifyVacancyHref(href, url) : null;
      if (!href || !title || (body === title && hrefClass !== "strong_id"))
        continue;
      // Editorial/product cards use the same article/heading markup. Require
      // observed vacancy semantics, never just a heading inside navigation.
      if (
        !/(?:job|position|vacanc|opening|posting)/iu.test(
          [href, attr(node, "class"), attr(node, "data-testid")].join(" "),
        ) &&
        !hrefClass &&
        !children.some((child) =>
          /(?:company|employer|location|job-location)/iu.test(
            attr(child, "class"),
          ),
        ) &&
        !/\b(?:remote|hybrid|on.?site|full.time|part.time|contract)\b/iu.test(
          body,
        )
      )
        continue;
    } else {
      const extracted = extractHeadinglessVacancyCard(
        node,
        children,
        url,
        headinglessHelpers,
      );
      if (!extracted) continue;
      // Avoid overwriting a richer enclosing <li>/<article> card with its inner <a>.
      if (
        node.tagName === "a" &&
        candidates.some(
          (prior) => prior.href === extracted.href && prior.inside.has(node),
        )
      ) {
        continue;
      }
      anchor = extracted.anchor;
      href = extracted.href;
      title = extracted.title;
      headinglessLocationHint = extracted.locationHint;
    }
    const paragraphs = children.filter((child) => child.tagName === "p");
    const isMetaLeaf = (child: Element) =>
      child !== heading &&
      (child.tagName === "p" ||
        child.tagName === "span" ||
        child.tagName === "div" ||
        child.tagName === "td" ||
        /^h[3-6]$/u.test(child.tagName)) &&
      (!heading || !descendants(child).includes(heading));
    const companyNode = heading
      ? (paragraphs.find((child) =>
          /(?:^|[-_\s])(?:company|employer)(?:$|[-_\s])/iu.test(
            attr(child, "class"),
          ),
        ) ??
        children.find(
          (child) =>
            isMetaLeaf(child) &&
            (/(?:^|[-_\s])(?:company|employer)(?:$|[-_\s])/iu.test(
              attr(child, "class"),
            ) ||
              attr(child, "itemprop") === "hiringOrganization"),
        ) ??
        paragraphs.find(
          (child) => children.indexOf(child) < children.indexOf(heading),
        ))
      : (paragraphs.find((child) =>
          /(?:^|[-_\s])(?:company|employer)(?:$|[-_\s])/iu.test(
            attr(child, "class"),
          ),
        ) ??
        children.find(
          (child) =>
            isMetaLeaf(child) &&
            (/(?:^|[-_\s])(?:company|employer)(?:$|[-_\s])/iu.test(
              attr(child, "class"),
            ) ||
              attr(child, "itemprop") === "hiringOrganization"),
        ));
    const companyHint = companyNode ? text(companyNode) : "";
    const locationNode = heading
      ? (paragraphs.find((child) =>
          /(?:^|[-_\s])(?:location|job-location)(?:$|[-_\s])/iu.test(
            attr(child, "class"),
          ),
        ) ??
        children.find(
          (child) =>
            isMetaLeaf(child) &&
            child !== companyNode &&
            /(?:^|[-_\s])(?:location|job-location)(?:$|[-_\s])/iu.test(
              attr(child, "class"),
            ),
        ) ??
        // Without an employer before the title, this could be the employer.
        (companyNode && children.indexOf(companyNode) < children.indexOf(heading)
          ? paragraphs.find(
              (child) =>
                children.indexOf(child) > children.indexOf(heading) &&
                child !== companyNode &&
                text(child) !== companyHint,
            )
          : undefined))
      : undefined;
    const locationHint = locationNode
      ? text(locationNode)
      : headinglessLocationHint;
    const existing = cards.get(href);
    const record = publishedCards.get(href);
    let postedAt = record?.postedAt;
    let postedAtText = record?.postedAtText;
    const nonPostingDateMeta =
      /(?:start|end|close|closing|expir|deadline|contract|valid.?through|duration)/iu;
    const times = children.filter((child) => {
      const property = attr(child, "itemprop");
      return (
        child.tagName === "time" &&
        (!property ||
          property === "datePosted" ||
          property === "datePublished") &&
        !nonPostingDateMeta.test(attr(child, "class"))
      );
    });
    // An explicitly attributed publication takes precedence over other clocks.
    const timeNode =
      times.find((child) => attr(child, "itemprop")) ??
      times.find((child) => attr(child, "datetime")) ??
      times[0];
    if (timeNode) {
      postedAt ??= publicationDate(attr(timeNode, "datetime")) ?? undefined;
      postedAtText = text(timeNode) || postedAtText;
    }
    if (!postedAtText) {
      for (const child of children) {
        const cls = attr(child, "class");
        if (
          !cls ||
          nonPostingDateMeta.test(cls) ||
          !/(?:(?:^|[-_\s]|__)(?:age|posted|posted-at|date-posted|posted-date|post-date|publish-date|published-date|publish(?:ed)?|time-ago)(?:$|[-_\s])|__(?:date|age|time)(?:$|\s))/iu.test(
            cls,
          )
        ) {
          continue;
        }
        const label = text(child);
        if (parseRelativePostingDate(label, referenceMs)) {
          postedAtText = label;
          break;
        }
      }
    }
    postedAt ??= publicationDate(postedAtText) ?? existing?.postedAt;
    postedAtText ||= existing?.postedAtText;
    cards.set(href, {
      ...record,
      url: href,
      title,
      // Visible and published cards can carry complementary facts. Keep
      // the original record once, even for nested card markup.
      text: [
        clean(pageTextWithoutNoiseOf(node)),
        ...(inventoryEvidence.get(href) ?? []),
      ].join("\n\n"),
      sourceId: source.id,
      sourceLabel: source.label,
      ...(companyHint && companyHint.length < 180 ? { companyHint } : {}),
      ...(locationHint ? { locationHint } : {}),
      ...(attr(anchor, "data-job-id")
        ? { sourceJobId: attr(anchor, "data-job-id") }
        : {}),
      ...(postedAt ? { postedAt } : {}),
      postedAtObservedAt,
      ...(postedAtText ? { postedAtText } : {}),
      // Profession screening reads the title, so an age or sponsored badge is not a new decision.
      cardFingerprint: fingerprint(title.trim().toLowerCase()),
    });
    candidates.push({ node, href, title, inside: new Set(children) });
  }
  // A "card" holding other vacancy cards is a directory section, such as a
  // category heading over its latest postings. Its link is an index to read
  // for postings, never a vacancy.
  const directoryMap = new Map<string, string>();
  const cardDirectories = new Map<string, string[]>();
  const wrappedCandidateNodes = new Set<Element>();
  for (const outer of candidates) {
    const wrapped = candidates.filter(
      (inner) => inner.href !== outer.href && outer.inside.has(inner.node),
    );
    if (!wrapped.length) continue;
    cards.delete(outer.href);
    if (
      outer.href !== url &&
      new URL(outer.href).origin === new URL(url).origin
    ) {
      if (!directoryMap.has(outer.href)) {
        directoryMap.set(outer.href, outer.title);
      }
      for (const inner of wrapped) {
        wrappedCandidateNodes.add(inner.node);
        const owners = cardDirectories.get(inner.href) ?? [];
        if (!owners.includes(outer.href)) owners.push(outer.href);
        cardDirectories.set(inner.href, owners);
      }
    }
  }
  const viewAllDirectoryLabel =
    /^(?:view|see|browse|show)\s+all\s+.{0,80}\b(?:jobs|roles|positions|vacancies|openings)\b/iu;
  for (const node of nodes) {
    if (excluded(node) || node.tagName !== "section") continue;
    const sectionChildren = descendants(node);
    const inside = new Set(sectionChildren);
    const wrapped = candidates.filter(
      (inner) => cards.has(inner.href) && inside.has(inner.node),
    );
    if (!wrapped.length) continue;
    const hasNestedCardSection = sectionChildren.some((child) => {
      if (child.tagName !== "section") return false;
      const nested = new Set(descendants(child));
      return wrapped.some((inner) => nested.has(inner.node));
    });
    if (hasNestedCardSection) continue;
    for (const child of sectionChildren) {
      if (child.tagName !== "a" || excluded(child)) continue;
      const label = text(child);
      if (!viewAllDirectoryLabel.test(label)) continue;
      const href = link(child, url);
      if (
        !href ||
        href === url ||
        cards.has(href) ||
        new URL(href).origin !== new URL(url).origin
      )
        continue;
      if (!directoryMap.has(href)) directoryMap.set(href, label);
      for (const inner of wrapped) {
        wrappedCandidateNodes.add(inner.node);
        const owners = cardDirectories.get(inner.href) ?? [];
        if (!owners.includes(href)) owners.push(href);
        cardDirectories.set(inner.href, owners);
      }
    }
  }
  // If a card also appears independently outside every directory section, keep
  // it unowned so skipping a directory never erases standalone listings.
  for (const candidate of candidates) {
    if (
      cards.has(candidate.href) &&
      !wrappedCandidateNodes.has(candidate.node)
    ) {
      cardDirectories.delete(candidate.href);
    }
  }
  const directories = [...directoryMap.keys()];
  const directoryEntries = [...directoryMap.entries()].map(
    ([dirUrl, label]) => ({
      url: dirUrl,
      label,
    }),
  );
  // A vacancy can have its own unlinked heading alongside linked
  // recommendations. Look for the page's vacancy outside those cards.
  if (
    !cards.has(url) &&
    ![...publishedCards.values()].some((card) => card.listingPage)
  ) {
    const root =
      nodes.find(
        (node) => node.tagName === "main" || attr(node, "role") === "main",
      ) ?? nodes.find((node) => node.tagName === "body");
    const otherCards = new Set(candidates.map(({ node }) => node));
    const content = (root ? descendants(root) : nodes).filter(
      (node) => !isInsideSkippedSubtree(node, otherCards),
    );
    const headings = content.filter(
      (node) => node.tagName === "h1" && text(node),
    );
    const hasJobSections = content.some(
      (node) =>
        /^h[2-4]$/u.test(node.tagName) &&
        /(?:about (?:the |this )?(?:role|job|position)|job description|responsibilities|requirements|qualifications|what you|aufgaben|anforderungen|vos missions|profil recherch)/iu.test(
          text(node),
        ),
    );
    const hasApplyAction = content.some(
      (node) =>
        (node.tagName === "a" || node.tagName === "button") &&
        /^(?:apply(?: now| for (?:this |the )?(?:job|role|position))?|bewerben|jetzt bewerben|postuler|solicitar|応募する)$/iu.test(
          text(node).trim(),
        ),
    );
    const heading = headings.length === 1 ? headings[0] : undefined;
    if (heading && hasJobSections && hasApplyAction) {
      const title = text(heading),
        body = root ? clean(textOfSkipping(root, otherCards)) : "";
      const field = (name: RegExp) =>
        content.find(
          (node) =>
            !excluded(node) &&
            name.test(
              [attr(node, "class"), attr(node, "itemprop")].join(" "),
            ) &&
            text(node).length < 180,
        );
      const siblings = heading.parentNode?.childNodes ?? [];
      const preceding = siblings
        .slice(0, siblings.indexOf(heading))
        .filter(element)
        .at(-1);
      // Many vacancies put employer and location together immediately above the title.
      // Read that observed byline, never the site's header or branding.
      const byline =
        preceding?.tagName === "p" ? text(preceding).split(/\s+[·|]\s+/u) : [];
      const employer = field(
        /(?:^|[\s_-])(?:company|employer|hiringOrganization)(?:$|[\s_-])/iu,
      );
      const place = field(/(?:^|[\s_-])(?:location|jobLocation)(?:$|[\s_-])/iu);
      const bylineEmployer = byline[0];
      const hasEmployerByline =
        byline.length >= 2 &&
        bylineEmployer &&
        bylineEmployer.toLowerCase() !== title.toLowerCase() &&
        !/^(?:home|careers|jobs|opportunities|remote|hybrid|on[ -]?site)$/iu.test(
          bylineEmployer,
        );
      const companyHint = employer
        ? text(employer)
        : hasEmployerByline
          ? bylineEmployer
          : undefined;
      const locationHint = place
        ? text(place)
        : hasEmployerByline
          ? byline[1]
          : undefined;
      if (
        body.length > title.length + 80 &&
        !/^(?:apply|sign in|log in|create (?:an )?account)\b/iu.test(title)
      )
        cards.set(url, {
          url,
          title,
          text: body,
          ...(companyHint ? { companyHint } : {}),
          ...(locationHint ? { locationHint } : {}),
          sourceId: source.id,
          sourceLabel: source.label,
          cardFingerprint: fingerprint(title.trim().toLowerCase()),
          listingPage: { html, finalUrl: url },
        });
    }
  }
  const sequentialNext = new Set<string>();
  const numberedNext: Array<{
    page: number;
    href: string;
    isCurrent: boolean;
  }> = [];
  // Read the observed control's accessible label, including counts and icons.
  // These are navigation semantics, never a site-specific URL builder.
  const moreLabel = (node: Element) =>
    /^(?:(?:load|show|view|see)\s+(?:\d+\s+)?more(?:\s+(?:jobs|roles|positions|vacancies|opportunities|results))?|more\s+(?:jobs|roles|positions|vacancies|opportunities|results)|next(?:\s+(?:page|results|jobs|positions|vacancies))?)(?:\s*[→›»]+)?$/iu.test(
      (attr(node, "aria-label") || text(node)).replace(/\s+/gu, " ").trim(),
    );
  const unavailable = (node: Element) => {
    for (
      let parent: Node | undefined = node;
      parent;
      parent =
        "parentNode" in parent ? (parent.parentNode ?? undefined) : undefined
    ) {
      if (
        element(parent) &&
        (parent.attrs.some(
          (a) => a.name === "hidden" || a.name === "disabled",
        ) ||
          attr(parent, "aria-hidden") === "true" ||
          attr(parent, "aria-disabled") === "true")
      )
        return true;
    }
    return false;
  };
  for (const node of nodes.filter((node) => node.tagName === "a")) {
    if (unavailable(node)) continue;
    const label = text(node).toLowerCase();
    let parent = node.parentNode;
    let inNavigation = false;
    while (parent && element(parent)) {
      if (parent.tagName === "nav" || attr(parent, "role") === "navigation") {
        inNavigation = true;
        break;
      }
      parent = parent.parentNode;
    }
    const isSequential =
      attr(node, "rel").split(/\s/u).includes("next") || moreLabel(node);
    const isNumbered = inNavigation && /^\d+$/u.test(label);
    if (!isSequential && !isNumbered) continue;
    const href = link(node, url);
    if (!href || new URL(href).origin !== new URL(url).origin) continue;
    if (isSequential) {
      // Discard self-links (e.g. a disabled/current "Next" placeholder) so they
      // cannot mask valid numbered forward links.
      if (href !== url) sequentialNext.add(href);
    } else if (isNumbered) {
      const pageNum = Number(label);
      if (Number.isSafeInteger(pageNum) && pageNum > 0) {
        numberedNext.push({
          page: pageNum,
          href,
          isCurrent:
            href === url || attr(node, "aria-current").toLowerCase() === "page",
        });
      }
    }
  }
  const next = new Set<string>();
  if (sequentialNext.size > 0) {
    // Prefer explicit forward controls (rel="next" / "Next" / "More") so
    // pagination walks pages strictly in site order rather than jumping ahead
    // to last-page archive links (e.g. "1, 2, ..., 201, 202").
    for (const href of sequentialNext) next.add(href);
  } else if (numberedNext.length > 0) {
    // Keep numbered pagination in ascending page order and drop trailing
    // ellipsis-jump clusters (gap > 2) so chronological pagination never jumps
    // straight into the archive tail.
    const byPage = new Map<
      number,
      { page: number; href: string; isCurrent: boolean }
    >();
    for (const entry of numberedNext) {
      if (!byPage.has(entry.page) || entry.isCurrent) {
        byPage.set(entry.page, entry);
      }
    }
    const sorted = [...byPage.values()].sort((a, b) => a.page - b.page);
    const clusters: Array<typeof sorted> = [];
    for (const entry of sorted) {
      const current = clusters.at(-1);
      if (!current || entry.page - current.at(-1)!.page > 2) {
        clusters.push([entry]);
      } else {
        current.push(entry);
      }
    }
    // Give explicit current-page markers precedence over URL query hints and
    // unlinked-current gaps (so "1 [current] 2 ... 97 99" stays on cluster 0).
    let activeClusterIndex = clusters.findIndex((cluster) =>
      cluster.some((entry) => entry.isCurrent),
    );
    if (activeClusterIndex === -1 && clusters.length > 1) {
      const pageMatch = /(?:[?&](?:page|p)=|\/page\/)(\d+)\b/iu.exec(url);
      const currentPage = pageMatch ? Number(pageMatch[1]) : null;
      if (currentPage !== null && Number.isSafeInteger(currentPage)) {
        const idx = clusters.findIndex((cluster) =>
          cluster.some(
            (entry) =>
              entry.page === currentPage ||
              entry.page === currentPage + 1 ||
              entry.page === currentPage - 1,
          ),
        );
        if (idx !== -1) activeClusterIndex = idx;
      }
    }
    if (activeClusterIndex === -1) {
      activeClusterIndex = clusters.findIndex((cluster) =>
        cluster.some((entry, idx) => {
          const prev = idx > 0 ? cluster[idx - 1] : undefined;
          return prev !== undefined && entry.page - prev.page === 2;
        }),
      );
    }
    if (activeClusterIndex === -1) activeClusterIndex = 0;
    for (const entry of clusters[activeClusterIndex] ?? []) {
      if (entry.href !== url) next.add(entry.href);
    }
  }
  const needsInteraction = nodes.some(
    (node) =>
      (node.tagName === "button" || attr(node, "role") === "button") &&
      !unavailable(node) &&
      moreLabel(node),
  );
  const portals = nodes
    .filter(
      (node) =>
        node.tagName === "a" &&
        PORTAL_LINK_LABEL.test(normalizePortalLabel(text(node))),
    )
    .flatMap((node) => {
      const href = link(node, url);
      return href && href !== url && !samePageAnchor(href, url) ? [href] : [];
    });
  const embeddedUrls: string[] = [];
  if (!cards.size) {
    const seenEmbedded = new Set<string>();
    for (const node of nodes) {
      if (excluded(node)) continue;
      const candidate =
        node.tagName === "iframe"
          ? urlAttr(node, "src", url)
          : node.tagName === "a"
            ? link(node, url)
            : null;
      if (
        !candidate ||
        candidate === url ||
        samePageAnchor(candidate, url) ||
        seenEmbedded.has(candidate)
      ) {
        continue;
      }
      seenEmbedded.add(candidate);
      embeddedUrls.push(candidate);
    }
  }
  if (!cards.size) {
    for (const heading of nodes.filter(
      (node) =>
        /^h[1-6]$/u.test(node.tagName) &&
        !excluded(node) &&
        /^(?:openings|jobs|positions|vacancies|opportunities)(?: by| in| across)\b/iu.test(
          text(node),
        ),
    )) {
      const parent = heading.parentNode;
      if (!parent || !("childNodes" in parent)) continue;
      const siblings = parent.childNodes;
      for (const sibling of siblings.slice(siblings.indexOf(heading) + 1)) {
        if (!element(sibling)) continue;
        if (!["ul", "ol"].includes(sibling.tagName)) break;
        const anchors = descendants(sibling).filter(
          (node) => node.tagName === "a" && !excluded(node),
        );
        // Counts distinguish opening directories from ordinary editorial lists.
        if (
          anchors.length < 2 ||
          !anchors.every((node) => /\d+\)?\s*$/u.test(text(node)))
        )
          break;
        for (const anchor of anchors) {
          const href = link(anchor, url);
          if (
            href &&
            href !== url &&
            !samePageAnchor(href, url) &&
            new URL(href).origin === new URL(url).origin
          )
            portals.push(href);
        }
        break;
      }
    }
  }
  return {
    cards: [...cards.values()],
    next: [...next],
    portals: deduplicatePortalUrls(portals, [url]),
    directories,
    directoryEntries,
    cardDirectories,
    embeddedUrls,
    needsInteraction,
    unlinked,
  };
}

const CHROME_CONTAINER_TAGS = new Set(["div", "ul", "ol", "section", "menu"]);
const PROMO_CONTAINER_TAGS = new Set(["div", "section", "p", "a"]);
const CHROME_ATTR_PATTERN =
  /(?:^|[\s_-])(?:sidebar|sidenav|navbar|navmenu|drawer|hamburger|site-?nav|top-?nav|main-?nav|left-?nav|right-?nav|mobile-?menu|mega-?menu|nav-?bar|nav-?menu|side-?bar|side-?nav|footer-?links|site-?footer|site-?header|cookie-?banner|consent-?banner|onetrust|cookiebot)(?:$|[\s_-])/iu;
const APPLY_ACTION_LABEL_PATTERN =
  /\b(?:apply|bewerben|postuler|solicitar|応募する)\b/iu;
const PROMO_BANNER_ATTR_PATTERN =
  /(?:^|[\s_-])(?:ad-?banner|banner-?ad|ads?-?box|ads?-?slot|ads?-?container|ads?-?wrapper|advertisement|sponsored-?(?:banner|box|card|block|post|slot)|promo(?:-?(?:banner|bar|box|card|strip|block|alert|cta|modal|notice))?|announcement(?:-?(?:banner|bar|box|strip))?|sale-?banner|discount-?banner|upsell(?:-?(?:banner|box|card))?|marketing-?banner|newsletter-?(?:banner|box|signup)|cta-?banner|campaign-?banner|top-?banner|flash-?sale)(?:$|[\s_-])/iu;
const PROMO_OFFER_TEXT_PATTERN =
  /(?:\b(?:black friday|cyber monday|limited[- ]time offer|flash sale|special offer|promo code|coupon code)\b[^.\n]{0,80}(?:\d{1,2}\s*%\s*off|-\s*\d{1,2}\s*%|save\s+\d{1,2}\s*%|first month|discount|deal|subscribe|upgrade))|(?:\b(?:-\s*\d{1,2}\s*%|\d{1,2}\s*%\s*off)\b[^.\n]{0,60}\b(?:first month|subscription|membership|pro plan|upgrade|promo|sale|off your|black friday|cyber monday)\b)/iu;
const STRAY_NON_CONTENT_TAG_PATTERN =
  /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>|<(?:link|meta)\b[^>]*\/?>|<\/?(?:link|meta|style|script|noscript|template)\b[^>]*>/giu;
const ENCODED_NON_CONTENT_TAG_PATTERN =
  /&lt;\s*\/?(?:link|meta|style|script|noscript|template)\b/iu;

function cleanListingText(rawText: string): string {
  let value = rawText;
  if (
    /<\/?[a-z][^>]*>/iu.test(value) ||
    ENCODED_NON_CONTENT_TAG_PATTERN.test(value)
  ) {
    value = htmlToPlainText(value);
  }
  if (STRAY_NON_CONTENT_TAG_PATTERN.test(value)) {
    STRAY_NON_CONTENT_TAG_PATTERN.lastIndex = 0;
    value = clean(value.replace(STRAY_NON_CONTENT_TAG_PATTERN, " "));
  }
  STRAY_NON_CONTENT_TAG_PATTERN.lastIndex = 0;
  return value;
}

// A short visible label can stand for a whole list of places on hover.
// Keep the expansion next to its label, including after a tooltip widget
// has moved the native title into a data attribute.
function tooltipText(node: Element, inner?: string): string {
  const title =
    attr(node, "title") ||
    attr(node, "data-bs-original-title") ||
    attr(node, "data-original-title") ||
    attr(node, "data-bs-title");
  if (!title) return "";
  const detail = (title.includes("<") ? htmlToPlainText(title) : title)
    .trim()
    .replace(/\s*\n\s*/gu, " · ")
    .replace(/\s+/gu, " ");
  const label = (inner ?? text(node)).replace(/\s+/gu, " ").trim();
  if (!detail || detail === label) return "";
  return `${inner ?? label} (tooltip: ${detail})`;
}

function textOfSkipping(node: Node, skipped: ReadonlySet<Element>): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  if (!element(node) && !("childNodes" in node)) return "";
  if (
    element(node) &&
    (ignoredElement(node) || node.tagName === "iframe" || skipped.has(node))
  )
    return "";
  if (element(node) && node.tagName === "img") return attr(node, "alt");
  const inner =
    "childNodes" in node
      ? node.childNodes.map((child) => textOfSkipping(child, skipped)).join("")
      : "";
  return element(node) && blocks.has(node.tagName) ? `\n${inner}\n` : inner;
}

function isNonSemanticChromeContainer(
  node: Element,
  protectedAncestors: ReadonlySet<Node>,
): boolean {
  const isChromeContainer = CHROME_CONTAINER_TAGS.has(node.tagName);
  const isPromoContainer = PROMO_CONTAINER_TAGS.has(node.tagName);
  if (!isChromeContainer && !isPromoContainer) return false;
  if (protectedAncestors.has(node)) return false;
  const subNodes = descendants(node).filter((child) => !excluded(child));
  if (
    subNodes.some(
      (child) =>
        child.tagName === "h1" ||
        child.tagName === "main" ||
        child.tagName === "article" ||
        child.tagName === "iframe" ||
        ((child.tagName === "a" || child.tagName === "button") &&
          APPLY_ACTION_LABEL_PATTERN.test(
            attr(child, "aria-label") || text(child),
          )),
    )
  )
    return false;
  const nodeText = text(node);
  if (!nodeText) return false;
  const anchors = subNodes.filter((child) => child.tagName === "a");
  const anchorCount = anchors.length + (node.tagName === "a" ? 1 : 0);
  const linkTextLen =
    node.tagName === "a"
      ? nodeText.length
      : anchors.reduce((sum, anchor) => sum + text(anchor).length, 0);
  const nonLinkTextLen = Math.max(0, nodeText.length - linkTextLen);
  const linkRatio = linkTextLen / nodeText.length;

  const marker = [
    attr(node, "id"),
    attr(node, "class"),
    attr(node, "data-testid"),
    attr(node, "aria-label"),
  ].join(" ");
  const hasPromoDataAttr = node.attrs.some((a) =>
    /^data-(?:ad|ads|promo|sponsor|campaign)(?:$|[-_])/iu.test(a.name),
  );
  if (
    isPromoContainer &&
    nodeText.length < 500 &&
    (PROMO_BANNER_ATTR_PATTERN.test(marker) || hasPromoDataAttr) &&
    !/^(?:apply(?: now| for (?:this |the )?(?:job|role|position))?)$/iu.test(
      nodeText,
    )
  ) {
    return true;
  }
  if (
    isPromoContainer &&
    nodeText.length <= 280 &&
    anchorCount >= 1 &&
    PROMO_OFFER_TEXT_PATTERN.test(nodeText)
  ) {
    return true;
  }
  if (!isChromeContainer) return false;
  if (CHROME_ATTR_PATTERN.test(marker)) {
    if (anchorCount >= 2 && (linkRatio >= 0.45 || nonLinkTextLen < 400)) {
      return true;
    }
    if (anchorCount <= 1 && nonLinkTextLen < 160) {
      return true;
    }
  }
  return (
    anchorCount >= 6 && linkRatio >= 0.6 && nonLinkTextLen / anchorCount < 25
  );
}

function collectNonSemanticChrome(
  root: Element,
  protectedAncestors: ReadonlySet<Node>,
): Set<Element> {
  const skipped = new Set<Element>();
  const stack: Element[] = [];
  const pushChildren = (parent: Node) => {
    if (!("childNodes" in parent)) return;
    for (let index = parent.childNodes.length - 1; index >= 0; index -= 1) {
      const child = parent.childNodes[index];
      if (child && element(child) && !ignoredElement(child)) stack.push(child);
    }
  };
  pushChildren(root);
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (isNonSemanticChromeContainer(current, protectedAncestors)) {
      skipped.add(current);
      continue;
    }
    pushChildren(current);
  }
  return skipped;
}

function findHeadingFallbackRoot(
  body: Element,
  anchorHeading: Element | undefined,
  skippedChrome: ReadonlySet<Element>,
): Element {
  if (!anchorHeading) return body;
  const headingTextLen = text(anchorHeading).length;
  const bodyCleanLen = clean(textOfSkipping(body, skippedChrome)).length;
  if (bodyCleanLen <= headingTextLen) return body;
  const minCaptureLen = Math.floor(bodyCleanLen * 0.6);

  let current = anchorHeading.parentNode;
  while (current && element(current) && current !== body) {
    const candidateLen = clean(textOfSkipping(current, skippedChrome)).length;
    if (candidateLen > headingTextLen && candidateLen >= minCaptureLen) {
      return current;
    }
    current = current.parentNode;
  }
  return body;
}

function isInsideSkippedSubtree(
  node: Element,
  skipped: ReadonlySet<Element>,
): boolean {
  if (skipped.size === 0) return false;
  for (
    let current: Node | undefined = node;
    current;
    current =
      "parentNode" in current ? (current.parentNode ?? undefined) : undefined
  ) {
    if (element(current) && skipped.has(current)) return true;
  }
  return false;
}

// Some detail pages also render the full catalogue as pairs of summary and
// description rows. Bind the published URL to its row group before reading
// prose, links, images or tooltips. A repeated job title is not an identifier.
function publishedRowGroup(nodes: Element[], pageUrl: string): Element | undefined {
  const matches: Element[] = [];
  for (const node of nodes) {
    if (node.tagName !== "tr" || !attr(node, "data-id")) continue;
    if (descendants(node).some((a) => {
      if (a.tagName !== "a" || !attr(a, "href") || attr(a, "itemprop") !== "url") return false;
      const target = link(a, pageUrl);
      return target && sameCanonicalPortalUrl(target, pageUrl);
    })) matches.push(node);
  }
  const selected = matches.at(0);
  if (!selected || matches.length !== 1) return;
  const parent = selected.parentNode;
  if (!parent || !element(parent)) return;
  const rows = parent.childNodes.filter(element).filter((row) => row.tagName === "tr" && attr(row, "data-id"));
  const own = rows.filter((row) => attr(row, "data-id") === attr(selected, "data-id"));
  // The catalogue can load after the selected pair. The same job must
  // read identically before and after adjacent vacancies arrive.
  if (!own.some((row) => (own.length !== rows.length || row !== selected) && descendants(row).some(
    (node) => attr(node, "itemprop") === "description" && text(node),
  ))) return;
  return { ...parent, childNodes: own };
}

// A row can contain an employer navigation panel inside the published
// description, before its heading. Keep the row's action links as evidence,
// but don't mix a menu of sibling listings into this role's prose.
function skipRowNavigation(rows: Element, skipped: Set<Element>) {
  for (const row of rows.childNodes.filter(element)) {
    const id = attr(row, "data-id");
    for (const description of descendants(row)) {
      if (attr(description, "itemprop") !== "description") continue;
      const parts = description.childNodes.filter(element);
      const heading = parts.findIndex((part) =>
        part.tagName === "h1" || descendants(part).some((node) => node.tagName === "h1"),
      );
      if (heading < 1) continue;
      for (const panel of parts.slice(0, heading)) {
        const children = panel.childNodes.filter(element);
        if (!children.some((node) => node.tagName === "a" && attr(node, "data-job-id") === id)) continue;
        if (!children.some((node) => node.tagName === "a" && descendants(node).some((child) => child.tagName === "h2"))) continue;
        for (const [index, node] of children.entries()) {
          const entries = node.childNodes.filter(element);
          if (entries.length < 2 || !entries.every((item) => item.tagName === "a")) continue;
          if (clean(textOfSkipping(node, new Set(entries)))) continue;
          skipped.add(node);
          const caption = children[index - 1];
          if (caption?.tagName === "p" && text(caption).endsWith(":")) skipped.add(caption);
        }
      }
    }
  }
}

/** Preserve the whole semantic listing, including requirements outside JSON-LD. */
export function readListingHtml(
  html: string,
  expectedTitle: string,
  visibleText?: string,
  pageUrl?: string,
): {
  scopedLinks?: { label: string; url: string }[];
  text: string;
  hasInteractiveContent: boolean;
  detailHeading: boolean;
  renderSuggested: boolean;
  inlineImages?: {
    alt: string;
    title: string;
    width: string;
    height: string;
  }[];
} {
  // These nodes never contribute visible detail text. Keep the original HTML
  // for published facts and links, but avoid parsing large hydration payloads
  // into a second tree just to discard them while reading the listing body.
  let hasApplicationScript = false;
  // Keep <iframe>, <svg>, <canvas>, and media elements for parse5 so
  // self-closing tags (<svg/>) and comments (<!-- <svg> -->) are always parsed
  // by the HTML5 parser (ignored/textOf still skip their text, while <iframe>
  // keeps hasInteractiveContent true). Strip comments and self-closing tags
  // first before discarding large script/style/noscript/template blobs.
  const visibleHtml = html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(
      /<(script|style|noscript|template)(?:(?=[\s/])((?:[^>"']|"[^"]*"|'[^']*')*?))?\/>/giu,
      (_match, tag: string, attributes?: string) => {
        if (
          tag.toLowerCase() === "script" &&
          scriptType(attributes ?? "") !== "application/ld+json"
        )
          hasApplicationScript = true;
        return " ";
      },
    )
    .replace(
      /<(script|style|noscript|template)(?=[\s/>])([^>]*)>[\s\S]*?<\/\1\s*>/giu,
      (_match, tag: string, attributes: string) => {
        if (
          tag.toLowerCase() === "script" &&
          scriptType(attributes) !== "application/ld+json"
        )
          hasApplicationScript = true;
        return " ";
      },
    )
    .replace(/<(?:link|meta)(?=[\s/>])[^>]*\/?>/giu, " ");
  const doc = parse(visibleHtml),
    allNodes = descendants(doc),
    nodes = allNodes.filter((node) => !excluded(node));
  const articles = nodes.filter((node) => node.tagName === "article");
  const normalizedExpectedTitle = expectedTitle.trim().toLowerCase();
  const article = articles.find((node) =>
    descendants(node).some(
      (child) =>
        child.tagName === "h1" &&
        text(child).toLowerCase() === normalizedExpectedTitle,
    ),
  );
  const rows = pageUrl ? publishedRowGroup(nodes, pageUrl) : undefined;
  const semanticRoot =
    rows ??
    article ??
    nodes.find(
      (node) => node.tagName === "main" || attr(node, "role") === "main",
    ) ??
    (articles.length === 1 ? articles[0] : undefined);
  let root: Node = semanticRoot ?? doc;
  let skippedChrome = new Set<Element>();
  const chromeScope =
    semanticRoot ?? nodes.find((node) => node.tagName === "body");
  if (chromeScope) {
    const scopeNodes = descendants(chromeScope).filter(
      (node) => !excluded(node),
    );
    const h1s = scopeNodes.filter(
      (node) => node.tagName === "h1" && text(node).length > 0,
    );
    const anchorHeading =
      (normalizedExpectedTitle
        ? (h1s.find(
            (node) => text(node).toLowerCase() === normalizedExpectedTitle,
          ) ??
          h1s.find((node) =>
            text(node).toLowerCase().includes(normalizedExpectedTitle),
          ))
        : undefined) ?? (h1s.length === 1 ? h1s[0] : undefined);
    const protectedAncestors = new Set<Node>();
    for (
      let current: Node | undefined = anchorHeading;
      current;
      current =
        "parentNode" in current ? (current.parentNode ?? undefined) : undefined
    ) {
      protectedAncestors.add(current);
    }
    skippedChrome = collectNonSemanticChrome(chromeScope, protectedAncestors);
    if (rows) skipRowNavigation(rows, skippedChrome);
    if (!semanticRoot) {
      root = findHeadingFallbackRoot(chromeScope, anchorHeading, skippedChrome);
    }
  }
  const rootNodes = descendants(root).filter(
    (node) => !excluded(node) && !isInsideSkippedSubtree(node, skippedChrome),
  );
  // A site can mount the job title above its main description. A matching
  // heading still signals that the page has rendered, even outside <main>.
  const detailHeading = !!rows || allNodes.some(
    (node) =>
      node.tagName === "h1" &&
      !excluded(node, true, true) &&
      text(node).toLowerCase() === normalizedExpectedTitle,
  );
  const bodyText =
    skippedChrome.size > 0
      ? clean(textOfSkipping(root, skippedChrome))
      : text(root);
  let description = cleanListingText(bodyText);
  // Rendered text can supply missing prose from frames. Choose the body
  // before adding tooltip labels, which don't count as rendered prose.
  if (
    !rows &&
    visibleText &&
    description.replace(expectedTitle, "").trim().length < 120
  ) {
    const visible = htmlToPlainText(visibleText, { stripPageChrome: true });
    if (visible.length > description.length) description = visible;
  }
  const tooltips = new Set(
    rootNodes.map((node) => tooltipText(node).trim()).filter(Boolean),
  );
  // Image-only descriptions disappear from both innerText and textContent.
  // Send the page's labels, never asset or tracking URLs, alongside the text.
  const inlineImages = rootNodes
    .filter((node) => node.tagName === "img")
    .map((node) => ({
      alt: attr(node, "alt"),
      title: attr(node, "title"),
      width: attr(node, "width"),
      height: attr(node, "height"),
    }));
  return {
    ...(rows && pageUrl ? { scopedLinks: listingPageEvidence(rows, pageUrl).links } : {}),
    ...(inlineImages.length ? { inlineImages } : {}),
    text: [description, ...tooltips].filter(Boolean).join("\n\n"),
    hasInteractiveContent: rootNodes.some((node) =>
      ["a", "button", "input", "select", "iframe"].includes(node.tagName),
    ),
    detailHeading,
    renderSuggested: !detailHeading && hasApplicationScript,
  };
}

const PAGE_NOISE_IGNORED_TAGS = new Set([
  "script",
  "style",
  "link",
  "meta",
  "template",
  "noscript",
  "svg",
  "canvas",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
]);

const COOKIE_CONSENT_ATTR_PATTERN =
  /(?:^|[\s_-])(?:onetrust|cookiebot|cookie-?(?:banner|consent|modal|overlay)|consent-?(?:banner|modal|overlay))(?:$|[\s_-])/iu;

function isHiddenOrNoiseNode(
  node: Element,
  stripNavAndFooter = false,
): boolean {
  if (PAGE_NOISE_IGNORED_TAGS.has(node.tagName)) return true;
  if (stripNavAndFooter && (node.tagName === "nav" || node.tagName === "footer"))
    return true;
  // A closed <dialog> is hidden by default in HTML; preserve <dialog open>.
  if (node.tagName === "dialog" && !node.attrs.some((a) => a.name === "open")) {
    return true;
  }
  if (
    node.attrs.some((a) => a.name === "hidden") ||
    attr(node, "aria-hidden") === "true" ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu.test(
      attr(node, "style"),
    )
  ) {
    return true;
  }
  const marker = [
    attr(node, "id"),
    attr(node, "class"),
    attr(node, "data-testid"),
    attr(node, "aria-label"),
  ].join(" ");
  if (COOKIE_CONSENT_ATTR_PATTERN.test(marker)) {
    const subNodes = descendants(node);
    const hasProtectedContent = subNodes.some(
      (child) =>
        child.tagName === "h1" ||
        child.tagName === "main" ||
        child.tagName === "article" ||
        child.tagName === "input" ||
        child.tagName === "select" ||
        child.tagName === "textarea" ||
        ((child.tagName === "a" || child.tagName === "button") &&
          APPLY_ACTION_LABEL_PATTERN.test(
            attr(child, "aria-label") || text(child),
          )),
    );
    if (!hasProtectedContent && text(node).length < 500) {
      return true;
    }
  }
  return false;
}

function pageTextWithoutNoiseOf(
  node: Node,
  stripNavAndFooter = false,
): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  if (!element(node) && !("childNodes" in node)) return "";
  if (element(node) && isHiddenOrNoiseNode(node, stripNavAndFooter)) return "";
  if (element(node) && node.tagName === "img") return attr(node, "alt");
  const content = node.childNodes
    .map((child) => pageTextWithoutNoiseOf(child, stripNavAndFooter))
    .join("");
  const inner = (element(node) && tooltipText(node, content)) || content;
  if (element(node) && node.tagName === "li") return `\n• ${inner}\n`;
  if (element(node) && node.tagName === "br") return "\n";
  return element(node) &&
    (blocks.has(node.tagName) ||
      ["header", "aside", "dt", "dd"].includes(node.tagName))
    ? `\n${inner}\n`
    : inner;
}

/**
 * Readable full-page text for page_read: preserves page title, site name,
 * headings, job content, sidebars with hiring rules, and ordinary navigation
 * (which sharePageText factors out across pages), while stripping hidden DOM,
 * inline SVGs/media, and unambiguous cookie-consent overlays without deleting
 * containers that hold apply controls, forms, or job text.
 */
export function readCleanPageText(
  html: string,
  options?: { stripNavAndFooter?: boolean },
): string {
  if (!html) return "";
  const stripNavAndFooter = options?.stripNavAndFooter === true;
  // Strip comments and self-closing script/style/noscript/template tags first;
  // parse5 handles <svg/>, <svg>...</svg>, <canvas>, and <dialog open> cleanly.
  const preStripped = html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(
      /<(?:script|style|noscript|template)(?:(?=[\s/])(?:[^>"']|"[^"]*"|'[^']*')*?)?\/>/giu,
      " ",
    )
    .replace(
      /<(script|style|noscript|template)(?=[\s/>])[^>]*>[\s\S]*?<\/\1\s*>/giu,
      " ",
    );
  const doc = parse(preStripped);
  const allNodes = descendants(doc);
  const isInsideIgnoredTag = (node: Element): boolean => {
    let parent: Node | undefined =
      "parentNode" in node ? (node.parentNode ?? undefined) : undefined;
    while (parent) {
      if (element(parent) && PAGE_NOISE_IGNORED_TAGS.has(parent.tagName)) {
        return true;
      }
      parent =
        "parentNode" in parent ? (parent.parentNode ?? undefined) : undefined;
    }
    return false;
  };
  const titleNode = allNodes.find(
    (node) => node.tagName === "title" && !isInsideIgnoredTag(node),
  );
  const title = titleNode
    ? clean(pageTextWithoutNoiseOf(titleNode)).replace(/\s+/gu, " ").trim()
    : "";
  const siteNameMeta = allNodes.find(
    (node) =>
      node.tagName === "meta" &&
      (attr(node, "property").toLowerCase() === "og:site_name" ||
        attr(node, "name").toLowerCase() === "og:site_name") &&
      attr(node, "content").trim().length > 0,
  );
  const siteName = siteNameMeta
    ? attr(siteNameMeta, "content").replace(/\s+/gu, " ").trim()
    : "";
  const body = allNodes.find((node) => node.tagName === "body") ?? doc;
  const bodyText = clean(pageTextWithoutNoiseOf(body, stripNavAndFooter));
  return [
    title ? `Page title: ${title}` : null,
    siteName ? `Site name: ${siteName}` : null,
    bodyText || null,
  ]
    .filter(Boolean)
    .join("\n\n");
}
