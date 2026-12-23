import type { DefaultTreeAdapterTypes as Tree } from "parse5";

type Node = Tree.Node;
type Element = Tree.Element;

const UUID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;
const NUMERIC_ID_PATTERN = /^\d{5,}$/u;
const SLUG_WITH_ID_PATTERN = /(?:^(\d{5,})-|-(\d{5,})$)/u;
const EXPLICIT_REQ_CODE_PATTERN =
  /(?:^|[_-])(?:jr|req|job)[_-]?\d{2,}(?:-\d+)?$|^r[_-]?\d{3,}(?:-\d+)?$|_[a-z]{1,4}\d{4,}(?:-\d+)?$/iu;

const VACANCY_QUERY_ID_PARAMS = new Set([
  "ashby_jid",
  "gh_jid",
  "jid",
  "job_id",
  "jobid",
  "opening_id",
  "openingid",
  "position_id",
  "positionid",
  "posting_id",
  "postingid",
  "req_id",
  "reqid",
  "requisition_id",
  "requisitionid",
  "vacancy_id",
  "vacancyid",
]);

const VACANCY_PATH_CONTAINERS = new Set([
  "apply",
  "career",
  "careers",
  "carrieres",
  "empleo",
  "empleos",
  "emploi",
  "emplois",
  "job",
  "jobb",
  "jobs",
  "karriere",
  "konkurse",
  "lavoro",
  "ledige-stillinger",
  "listing",
  "listings",
  "offer",
  "offers",
  "offre",
  "offres",
  "ofertas",
  "oferty",
  "opening",
  "openings",
  "opportunities",
  "opportunity",
  "position",
  "positions",
  "posting",
  "postings",
  "praca",
  "pune",
  "requisition",
  "requisitions",
  "role",
  "roles",
  "stelle",
  "stellen",
  "stellenangebote",
  "stillinger",
  "tyopaikat",
  "vacancies",
  "vacancy",
  "vacature",
  "vacatures",
  "vaga",
  "vagas",
]);

const SHORT_ATS_PATH_CONTAINERS = new Set(["j", "o", "p"]);
const CAREER_HOST_HINT =
  /(?:^|[.-])(?:jobs?|careers?|hiring|hire|recruit|talent|work|ats)(?:$|[.-])/iu;

const NON_VACANCY_PATH_SEGMENTS = new Set([
  "about",
  "about-us",
  "auth",
  "author",
  "authors",
  "benefits",
  "blog",
  "changelog",
  "company",
  "contact",
  "cookies",
  "culture",
  "customers",
  "departments",
  "diversity",
  "docs",
  "early-careers",
  "events",
  "faq",
  "faqs",
  "features",
  "graduates",
  "handbook",
  "help",
  "inclusion",
  "internships",
  "legal",
  "life",
  "locations",
  "login",
  "logout",
  "member",
  "members",
  "news",
  "perks",
  "podcast",
  "podcasts",
  "press",
  "pricing",
  "privacy",
  "profile",
  "profiles",
  "security",
  "signin",
  "signup",
  "status",
  "statuses",
  "students",
  "support",
  "teams",
  "terms",
  "tweet",
  "tweets",
  "university",
  "user",
  "users",
  "values",
  "video",
  "videos",
  "webinar",
  "webinars",
]);

const GENERIC_INDEX_LEAVES = new Set([
  "all",
  "all-jobs",
  "all-roles",
  "apply",
  "career",
  "careers",
  "current-openings",
  "en",
  "eu",
  "index",
  "job",
  "jobs",
  "list",
  "open-positions",
  "open-roles",
  "openings",
  "opportunities",
  "positions",
  "postings",
  "roles",
  "search",
  "us",
  "vacancies",
]);

const ACTION_CTA_LABEL =
  /^(?:(?:apply(?:\s+now)?|read\s+more|learn\s+more|view(?:\s+(?:job|role|position|opening|details|more))?|see\s+(?:job|role|position|opening|details|more)|details?|more)(?:\s*(?:→|↗|›|»|->|>))?|→|↗|›|»|->|>)$/iu;

const GENERIC_NAV_TITLE =
  /^(?:(?:back\s+to\s+)?careers?|(?:view|see|explore|browse|search|find|check\s+out)\s+(?:all\s+|our\s+|current\s+|available\s+|open\s+)*(?:jobs|roles|positions|opportunities|vacancies).*|(?:all|open|current|available)\s+(?:jobs|roles|positions|opportunities|vacancies)|apply(?:\s+now)?|read\s+more|learn\s+more|home|sign\s+in|log\s+in|join\s+us)$/iu;

const CARD_SEMANTIC_ATTR =
  /(?:job[-_]?(?:row|item|card|listing|post|link|opening)|careers?\/position|position[-_]?(?:row|item|card|link)|vacanc|opening[-_]?(?:row|item|card)|posting[-_]?(?:row|item|card)|role[-_]?(?:row|item|card))/iu;

const TITLE_SEMANTIC_ATTR =
  /(?:(?:^|[-_\s/]|__)(?:title|job[-_]?title|position[-_]?title|job[-_]?role|role[-_]?title|role[-_]?name)(?:$|[-_\s/]|__|\d)|jobRole|jobTitle|positionTitle)/iu;

const LOCATION_SEMANTIC_ATTR =
  /(?:(?:^|[-_\s/]|__)(?:location|locations|job[-_]?location)(?:$|[-_\s/]|__|\d)|jobLocation)/iu;

const NON_TITLE_CHILD_ATTR =
  /(?:location|locations|jobLocation|office|department|team|category|date|time|posted|action|button|btn|cta|arrow|icon|badge|tag|learnMore|learn[-_]?more|readMore|read[-_]?more)/iu;

const WORK_MODE_OR_CTA_TEXT =
  /\b(?:remote|hybrid|on.?site|full.time|part.time|contract|apply|read more|learn more|view role|view job)\b/iu;

const CARD_META_CHILD_ATTR =
  /(?:company|employer|location|locations|jobLocation|department|team|workplace|jobRole|position-title|position-locations)/iu;

/**
 * Canonical comparison key for portal / index URL deduplication.
 * Ignores trailing slashes and non-SPA fragments while preserving query params
 * and SPA hash routes (`#/...`, `#!...`).
 */
export function canonicalPortalUrlKey(raw: string): string {
  const parsed = URL.parse(raw.trim());
  if (!parsed) return raw.trim().toLowerCase();
  if (
    parsed.hash &&
    !parsed.hash.startsWith("#/") &&
    !parsed.hash.startsWith("#!")
  ) {
    parsed.hash = "";
  }
  const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}${parsed.hash}`;
}

export function sameCanonicalPortalUrl(left: string, right: string): boolean {
  return canonicalPortalUrlKey(left) === canonicalPortalUrlKey(right);
}

/** Deduplicate portal URLs canonically while dropping self-links. */
export function deduplicatePortalUrls(
  urls: readonly string[],
  selfUrls: readonly string[],
): string[] {
  const selfKeys = new Set(selfUrls.map(canonicalPortalUrlKey));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const href of urls) {
    const key = canonicalPortalUrlKey(href);
    if (selfKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(href);
  }
  return result;
}

export type VacancyHrefKind = "strong_id" | "career_path" | null;

export function classifyVacancyHref(
  href: string,
  pageUrl: string,
): VacancyHrefKind {
  if (sameCanonicalPortalUrl(href, pageUrl)) return null;
  const parsed = URL.parse(href);
  if (!parsed || !/^https?:$/u.test(parsed.protocol)) return null;

  const rawSegments = parsed.pathname.split("/").filter(Boolean);
  const lowerSegments = rawSegments.map((segment) => segment.toLowerCase());

  if (lowerSegments.some((segment) => NON_VACANCY_PATH_SEGMENTS.has(segment))) {
    return null;
  }

  for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
    if (!VACANCY_QUERY_ID_PARAMS.has(rawKey.toLowerCase())) continue;
    const value = rawValue.trim();
    if (
      value &&
      (UUID_PATTERN.test(value) ||
        NUMERIC_ID_PATTERN.test(value) ||
        EXPLICIT_REQ_CODE_PATTERN.test(value))
    ) {
      return "strong_id";
    }
  }

  const effectiveSegments = [...rawSegments];
  const tail = effectiveSegments.at(-1)?.toLowerCase();
  if (
    effectiveSegments.length >= 3 &&
    (tail === "apply" || tail === "application")
  ) {
    effectiveSegments.pop();
  }
  const leaf = effectiveSegments.at(-1);
  if (!leaf || effectiveSegments.length < 2) return null;
  const lowerLeaf = leaf.toLowerCase();
  if (GENERIC_INDEX_LEAVES.has(lowerLeaf)) return null;

  if (
    UUID_PATTERN.test(leaf) ||
    NUMERIC_ID_PATTERN.test(leaf) ||
    SLUG_WITH_ID_PATTERN.test(leaf) ||
    EXPLICIT_REQ_CODE_PATTERN.test(leaf)
  ) {
    return "strong_id";
  }

  const parentSegments = effectiveSegments
    .slice(0, -1)
    .map((segment) => segment.toLowerCase());
  if (parentSegments.some((segment) => VACANCY_PATH_CONTAINERS.has(segment))) {
    return "career_path";
  }
  return null;
}

export interface HeadinglessCardHelpers {
  attr: (node: Element, key: string) => string;
  descendants: (node: Node) => Element[];
  excluded: (node: Element) => boolean;
  link: (node: Element, base: string) => string | null;
  text: (node: Node) => string;
}

export interface HeadinglessVacancyCard {
  anchor: Element;
  href: string;
  title: string;
  locationHint?: string;
}

function isDescendantOf(node: Element, ancestor: Element): boolean {
  let current: Node | null | undefined = node.parentNode;
  while (current) {
    if (current === ancestor) return true;
    current = "parentNode" in current ? current.parentNode : null;
  }
  return false;
}

function elementMarker(node: Element, attr: HeadinglessCardHelpers["attr"]): string {
  return [attr(node, "class"), attr(node, "data-testid")].filter(Boolean).join(" ");
}

function hasVisibleTextNode(
  node: Node,
  excluded: (element: Element) => boolean,
): boolean {
  if (node.nodeName === "#text") {
    return (node as Tree.TextNode).value.trim().length > 0;
  }
  if (!("childNodes" in node)) return false;
  if ("tagName" in node && excluded(node as Element)) return false;
  return node.childNodes.some((child) => hasVisibleTextNode(child, excluded));
}

function isCleanTitleText(value: string): boolean {
  const trimmed = value.replace(/\s+/gu, " ").trim();
  if (trimmed.length < 2 || trimmed.length > 200) return false;
  if (ACTION_CTA_LABEL.test(trimmed) || GENERIC_NAV_TITLE.test(trimmed)) {
    return false;
  }
  return /[\p{L}]/u.test(trimmed);
}

export interface CardReading {
  /**
   * A link laid over this card: the card's address, however many other
   * links the card holds.
   */
  overlay?: Element;
  /**
   * Another card of this card's list was read as a vacancy on this page, so
   * this one is a vacancy of the same list whatever its own wording shows.
   */
  sameListAsVacancy?: boolean;
}

/**
 * Extracts a modern direct career page vacancy card whose title lives in
 * spans/divs/paragraphs rather than an `<h1>..<h6>` heading.
 */
export function extractHeadinglessVacancyCard(
  node: Element,
  children: readonly Element[],
  pageUrl: string,
  helpers: HeadinglessCardHelpers,
  reading: CardReading = {},
): HeadinglessVacancyCard | null {
  const { overlay, sameListAsVacancy = false } = reading;
  let anchor: Element | undefined;
  let repeatedTitle: string | undefined;
  if (overlay) {
    anchor = overlay;
  } else if (node.tagName === "a") {
    anchor = node;
  } else {
    const anchors = children.filter(
      (child) =>
        child.tagName === "a" &&
        !helpers.excluded(child) &&
        Boolean(helpers.link(child, pageUrl)),
    );
    if (anchors.length === 1) {
      anchor = anchors[0]!;
    } else {
      // A full-card link and the visible title often point to the same
      // posting. Employer, benefits and category links have other targets.
      // Keep the wrapper's date, pay, location and other evidence together.
      const byUrl = new Map<string, Element[]>();
      for (const a of anchors) {
        const href = helpers.link(a, pageUrl);
        if (!helpers.attr(a, "href") || !href || href === pageUrl || !classifyVacancyHref(href, pageUrl)) continue;
        const group = byUrl.get(href) ?? [];
        group.push(a);
        byUrl.set(href, group);
      }
      const repeated = [...byUrl.values()].filter((group) => group.length > 1);
      if (repeated.length === 1) {
        const primary = repeated[0];
        if (!primary) return null;
        const labels = new Map<string, Element>();
        for (const a of primary) {
          const label = helpers.text(a).replace(/\s+/gu, " ").trim();
          if (isCleanTitleText(label)) labels.set(label, a);
        }
        if (labels.size !== 1) return null;
        const firstEntry = [...labels.entries()][0];
        if (!firstEntry) return null;
        [repeatedTitle, anchor] = firstEntry;
      } else if (byUrl.size === 1 && repeated.length === 0) {
        const only = [...byUrl.values()][0]?.[0];
        if (!only) return null;
        const label = helpers.text(only).replace(/\s+/gu, " ").trim();
        if (!isCleanTitleText(label)) return null;
        anchor = only;
      } else {
        return null;
      }
    }
    // When the anchor already carries the full card text, let the anchor node
    // itself emit the card to avoid duplicate wrapper processing.
    if (helpers.text(node) === helpers.text(anchor)) return null;
  }

  if (helpers.attr(anchor, "hreflang").trim()) return null;
  const href = helpers.link(anchor, pageUrl);
  if (!href) return null;
  const hrefKind = classifyVacancyHref(href, pageUrl);
  // Only a link laid over a card is its address whatever that address looks like.
  if (!hrefKind && !(overlay && sameListAsVacancy)) return null;

  const body = helpers.text(node);
  if (!body) return null;

  const nodeMarkers = [
    elementMarker(node, helpers.attr),
    anchor !== node ? elementMarker(anchor, helpers.attr) : "",
  ]
    .filter(Boolean)
    .join(" ");

  // A bare numeric path can point to any document, including a team
  // member on the same domain. Look for card structure or a vacancy route.
  const target = new URL(href);
  const segments = target.pathname.split("/").filter(Boolean);
  const parentSegments = segments
    .slice(0, -1)
    .map((part) => part.toLowerCase());
  const hasShortAtsRoute =
    CAREER_HOST_HINT.test(target.hostname) &&
    parentSegments.some((part) => SHORT_ATS_PATH_CONTAINERS.has(part));
  const standaloneNumber =
    NUMERIC_ID_PATTERN.test(segments.at(-1) ?? "") &&
    !parentSegments.some((part) => VACANCY_PATH_CONTAINERS.has(part)) &&
    !hasShortAtsRoute;
  const hasCardSemantics =
    sameListAsVacancy ||
    (repeatedTitle && children.some((child) => child.tagName === "time")) ||
    (hrefKind === "strong_id" && !standaloneNumber) ||
    CARD_SEMANTIC_ATTR.test(nodeMarkers) ||
    children.some((child) =>
      CARD_META_CHILD_ATTR.test(elementMarker(child, helpers.attr)),
    ) ||
    WORK_MODE_OR_CTA_TEXT.test(body);
  if (!hasCardSemantics) return null;

  // 1. Prefer explicitly marked title/role elements (e.g. position-title, jobRole).
  let titleNode: Element | undefined = repeatedTitle ? anchor : undefined;
  let title = repeatedTitle ?? "";
  for (const child of repeatedTitle ? [] : children) {
    if (helpers.excluded(child)) continue;
    const marker = elementMarker(child, helpers.attr);
    if (!marker || !TITLE_SEMANTIC_ATTR.test(marker)) continue;
    const candidate = helpers.text(child).replace(/\s+/gu, " ").trim();
    if (isCleanTitleText(candidate)) {
      titleNode = child;
      title = candidate;
      break;
    }
  }

  // 2. Otherwise inspect leaf-like text elements in DOM order, skipping
  //    location/action/metadata nodes and generic CTAs.
  if (!title) {
    const visibleChildren = children.filter((child) => !helpers.excluded(child));
    const skippedBranches: Element[] = [];
    for (const child of visibleChildren) {
      if (
        child.tagName === "img" ||
        child.tagName === "picture" ||
        child.tagName === "figure"
      ) {
        continue;
      }
      if (skippedBranches.some((branch) => isDescendantOf(child, branch))) {
        continue;
      }
      const marker = elementMarker(child, helpers.attr);
      if (marker && NON_TITLE_CHILD_ATTR.test(marker)) {
        skippedBranches.push(child);
        continue;
      }
      if (!hasVisibleTextNode(child, helpers.excluded)) continue;
      const childText = helpers.text(child).replace(/\s+/gu, " ").trim();
      if (!childText) continue;
      // Only take leaf text containers (no descendant element carrying distinct
      // sub-lines) so a wrapper div holding title + location doesn't swallow both.
      const subTextElements = helpers
        .descendants(child)
        .filter(
          (sub) =>
            !helpers.excluded(sub) &&
            helpers.text(sub).replace(/\s+/gu, " ").trim().length > 0,
        );
      if (
        subTextElements.some((sub) => {
          const subText = helpers.text(sub).replace(/\s+/gu, " ").trim();
          return subText !== childText;
        })
      ) {
        continue;
      }
      if (isCleanTitleText(childText)) {
        titleNode = child;
        title = childText;
        break;
      }
    }
  }

  // 3. Minimalist title-only anchor with a strong posting ID (e.g. `/jobs/123456`).
  // Require real visible text (never an avatar/logo image-only anchor).
  if (!title && hrefKind === "strong_id" && hasVisibleTextNode(anchor, helpers.excluded)) {
    const anchorText = helpers.text(anchor).replace(/\s+/gu, " ").trim();
    if (anchorText.length >= 4 && isCleanTitleText(anchorText)) {
      title = anchorText;
    }
  }

  // 4. A link laid over the card carries the card's name itself.
  if (!title && overlay) {
    const name = (
      helpers.attr(overlay, "aria-label") || helpers.attr(overlay, "title")
    )
      .replace(/\s+/gu, " ")
      .trim();
    if (isCleanTitleText(name)) title = name;
  }

  if (!title) return null;

  // Require surrounding card context unless the URL carries a strong posting ID.
  const normalizedBody = body.replace(/\s+/gu, " ").trim();
  if (
    normalizedBody === title &&
    hrefKind !== "strong_id" &&
    !sameListAsVacancy
  )
    return null;

  let locationHint: string | undefined;
  for (const child of children) {
    if (helpers.excluded(child)) continue;
    if (
      titleNode &&
      (child === titleNode ||
        isDescendantOf(child, titleNode) ||
        isDescendantOf(titleNode, child))
    ) {
      continue;
    }
    const marker = elementMarker(child, helpers.attr);
    if (!marker || !LOCATION_SEMANTIC_ATTR.test(marker)) continue;
    const loc = helpers.text(child).replace(/\s+/gu, " ").trim();
    if (loc.length >= 2 && loc.length <= 180 && loc !== title) {
      locationHint = loc;
      break;
    }
  }

  return {
    anchor,
    href,
    title,
    ...(locationHint ? { locationHint } : {}),
  };
}
