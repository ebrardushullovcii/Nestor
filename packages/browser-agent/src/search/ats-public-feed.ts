import type {
  ListingCard,
  ListingSearchReader,
  SourceInventory,
  WorkMode,
} from "@nestor/contracts";
import { publicationDate } from "./posting-date";
import { fingerprint } from "./fingerprint";
import { htmlToPlainText } from "./listing-detail-extraction";
import {
  createPaginationWindowTracker,
  type PaginationProgressFact,
} from "./pagination-exhaustion";
import {
  invokeUndatedPaginationCheck,
  UNDATED_PAGINATION_CHECK_CADENCE,
  type UndatedPaginationDecision,
  type UndatedPaginationPageSample,
} from "./undated-pagination-decision";
type Data = Record<string, unknown>;
type Address = { board: string; endpoint: string; detail: string | null };
type Detail = {
  title: string;
  company: string;
  location: string;
  locationDetails: string[];
  jobLocations: string[];
  description: string;
  employmentType: string | null;
  department: string | null;
  team: string | null;
  salaryText: string | null;
  postedAt: string | null;
  closed: boolean;
  remote?: boolean;
  hybrid?: boolean;
  onsite?: boolean;
  sourceJobId?: string;
  canonicalUrl?: string;
  applicationUrl?: string;
  metadata?: Record<string, unknown>;
};

export interface StructuredAtsPosting {
  provider: string;
  /** Final URL of the response containing the employer's own posting data. */
  observedUrl: string;
  requestedUrl: string;
  canonicalUrl: string;
  applicationUrl: string | null;
  sourceJobId: string | null;
  title: string;
  company: string | null;
  /** Primary + all secondary/office/country locations surfaced verbatim. */
  location: string;
  /** Structured location/office/country breakdown verbatim from the ATS JSON. */
  locationDetails: string[];
  /** The job's location fields, without office or address enrichment. */
  jobLocations?: string[];
  /** Additional structured ATS metadata fields (offices, workplaceType, state, custom metadata). */
  metadata: Record<string, unknown>;
  workModes: WorkMode[];
  employmentType: string | null;
  department: string | null;
  team: string | null;
  salaryText: string | null;
  postedAt: string | null;
  /** Complete plain-text description (body + sections/requirements/benefits/additional). */
  description: string;
  /** Provider-confirmed closed flag when the JSON explicitly marks the role unavailable. */
  providerClosed: boolean;
}
interface Adapter {
  provider: string;
  /** True when the feed lists only currently open active requisitions. */
  listsOnlyActiveOpenings: boolean;
  match(url: URL): Address | null;
  rows: string;
  /**
   * The listing total this page reports: null when the provider never
   * reports one, undefined when this page does not restate it.
   */
  total(data: Data, offset: number): number | null | undefined;
  query?(offset: number): Record<string, unknown>;
  listUrl(address: Address): string;
  card(
    data: Data,
    row: Data,
    address: Address,
  ): {
    url: string;
    location: string;
    company?: string;
    id?: string;
    extra?: string;
    postedAtText?: string;
  };
  detailUrl(address: Address): string;
  detail(
    data: Data,
    card?: Pick<ListingCard, "companyHint" | "url">,
    detailId?: string | null,
  ): Detail;
}
const object = (value: unknown): Data =>
  value && typeof value === "object" ? (value as Data) : {};
const string = (value: unknown): string =>
  typeof value === "string" ? value : "";
const uniqueNonEmpty = (values: readonly string[]): string[] => [
  ...new Set(values.map((value) => value.trim()).filter(Boolean)),
];
const locationList = (values: unknown): string[] =>
  uniqueNonEmpty(
    (Array.isArray(values) ? values : [values]).map((value) => {
      if (typeof value === "string") return value;
      const row = object(value);
      return [
        string(row.city),
        string(row.region),
        string(row.country) || string(row.countryCode),
      ]
        .filter(Boolean)
        .join(", ");
    }),
  );
const locations = (values: unknown): string => locationList(values).join("; ");
const bodyText = (...sections: unknown[]): string =>
  sections
    .map((section) => htmlToPlainText(string(section)))
    .filter(Boolean)
    .join("\n\n");
const httpUrlOrUndefined = (value: string): string | undefined => {
  const parsed = URL.parse(value.trim());
  return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")
    ? parsed.href
    : undefined;
};

/** Provider protocols, never employer-specific policy. */
const SOURCE_CAPABILITY_RULES: readonly Adapter[] = [
  {
    provider: "workday",
    listsOnlyActiveOpenings: true,
    match(url) {
      if (!/(?:^|\.)myworkdayjobs\.com$/iu.test(url.hostname)) return null;
      const parts = url.pathname.split("/").filter(Boolean),
        locale = /^[a-z]{2}-[A-Z]{2}$/u.test(parts[0] ?? "")
          ? parts.shift()
          : null,
        site = parts.shift();
      if (!site || (parts.length && parts[0] !== "job")) return null;
      const detailParts =
        parts.length > 2 && parts.at(-1)?.toLowerCase() === "apply"
          ? parts.slice(0, -1)
          : parts;
      return {
        board: new URL(`${locale ? `/${locale}` : ""}/${site}`, url).href,
        endpoint: new URL(
          `/wday/cxs/${encodeURIComponent(url.hostname.split(".")[0] ?? "")}/${encodeURIComponent(site)}`,
          url,
        ).href,
        detail: detailParts.length ? "/" + detailParts.join("/") : null,
      };
    },
    rows: "jobPostings",
    total(data, offset) {
      // Workday's jobs endpoint reports the total on the first page only and
      // answers 0 on every later page, including pages that return listings.
      if (offset > 0 && data.total === 0) return undefined;
      if (
        typeof data.total !== "number" ||
        !Number.isSafeInteger(data.total) ||
        data.total < 0
      )
        throw new Error(
          "The public provider feed did not report its listing total.",
        );
      return data.total;
    },
    query: (offset) => ({
      appliedFacets: {},
      limit: 20,
      offset,
      searchText: "",
    }),
    listUrl: (address) => address.endpoint + "/jobs",
    card: (_data, row, address) => ({
      url: address.board + string(row.externalPath),
      location: string(row.locationsText),
      id: Array.isArray(row.bulletFields) ? string(row.bulletFields[0]) : "",
      postedAtText: string(row.postedOn),
    }),
    detailUrl: (address) => address.endpoint + address.detail,
    detail(data) {
      const job = object(data.jobPostingInfo);
      const primaryLocation = string(job.location);
      const additionalLocations = Array.isArray(job.additionalLocations)
        ? job.additionalLocations.map(string)
        : [];
      const countryDescriptor = string(object(job.country).descriptor);
      const remoteType = string(job.remoteType);
      const locationDetails = uniqueNonEmpty([
        primaryLocation,
        ...additionalLocations,
        countryDescriptor,
      ]);
      const canonicalUrl = httpUrlOrUndefined(string(job.externalUrl));
      const applicationUrl =
        httpUrlOrUndefined(string(job.applyUrl)) ?? canonicalUrl;
      return {
        title: string(job.title),
        company: string(object(data.hiringOrganization).name),
        location: locationDetails.join("; "),
        locationDetails,
        jobLocations: uniqueNonEmpty([primaryLocation, ...additionalLocations]),
        description: bodyText(job.jobDescription),
        employmentType: string(job.timeType) || null,
        department: null,
        team: null,
        salaryText: null,
        postedAt: string(job.startDate) || null,
        closed: job.canApply === false || job.posted === false,
        remote: /\bremote\b/iu.test(remoteType),
        hybrid: /\bhybrid\b/iu.test(remoteType),
        onsite: /\bon[- ]?site\b/iu.test(remoteType),
        sourceJobId: string(job.jobReqId),
        ...(canonicalUrl ? { canonicalUrl } : {}),
        ...(applicationUrl ? { applicationUrl } : {}),
        metadata: {
          ...(remoteType ? { remoteType } : {}),
          ...(countryDescriptor ? { country: countryDescriptor } : {}),
          ...(additionalLocations.length > 0
            ? { additionalLocations: uniqueNonEmpty(additionalLocations) }
            : {}),
          ...(typeof job.canApply === "boolean"
            ? { canApply: job.canApply }
            : {}),
          ...(typeof job.posted === "boolean" ? { posted: job.posted } : {}),
        },
      };
    },
  },
  {
    provider: "workable",
    listsOnlyActiveOpenings: true,
    match(url) {
      if (url.hostname !== "apply.workable.com") return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const isDetail =
        (parts.length === 3 && parts[1] === "j") ||
        (parts.length === 4 &&
          parts[1] === "j" &&
          parts[3]?.toLowerCase() === "apply");
      if (!parts[0] || parts[0] === "api" || (parts.length !== 1 && !isDetail))
        return null;
      return {
        board: new URL("/" + parts[0], url).href,
        endpoint: new URL(
          "/api/v1/widget/accounts/" + encodeURIComponent(parts[0]),
          url,
        ).href,
        detail: isDetail ? (parts[2] ?? null) : null,
      };
    },
    rows: "jobs",
    total: () => null,
    listUrl: (address) => address.endpoint,
    card: (data, row, address) => ({
      url: string(row.shortcode)
        ? address.board + "/j/" + encodeURIComponent(string(row.shortcode))
        : string(row.url),
      location:
        locations(row.locations) ||
        [row.city, row.country].map(string).filter(Boolean).join(", "),
      company: string(data.name),
      id: string(row.shortcode),
      extra: [
        string(row.employment_type),
        row.telecommuting === true ? "Remote" : "",
      ]
        .filter(Boolean)
        .join("\n"),
      postedAtText: string(row.published_on),
    }),
    detailUrl: (address) =>
      new URL(
        `/api/v2/accounts/${encodeURIComponent(new URL(address.board).pathname.slice(1))}/jobs/${encodeURIComponent(address.detail!)}`,
        address.board,
      ).href,
    detail(job, card, detailId) {
      const locationDetails = uniqueNonEmpty([
        ...locationList(job.locations),
        ...locationList(job.location),
      ]);
      const department = Array.isArray(job.department)
        ? uniqueNonEmpty(job.department.map(string)).join(", ") || null
        : string(job.department) || null;
      const workplace = string(job.workplace);
      const state = string(job.state);
      const primaryBody = bodyText(job.description, job.requirements);
      const description = primaryBody
        ? bodyText(job.description, job.requirements, job.benefits)
        : "";
      return {
        title: string(job.title),
        company: string(object(job.company).name) || card?.companyHint || "",
        location: locationDetails.join("; "),
        locationDetails,
        jobLocations: locationDetails,
        description,
        remote: job.remote === true || workplace === "remote",
        hybrid: workplace === "hybrid",
        onsite: workplace === "on_site" || workplace === "onsite",
        employmentType:
          (
            {
              full: "Full-time",
              part: "Part-time",
              contract: "Contract",
              temporary: "Temporary",
              internship: "Internship",
            } as Record<string, string>
          )[string(job.type)] ??
          (string(job.type) || null),
        department,
        team: null,
        salaryText: null,
        postedAt: string(job.published) || null,
        closed: Boolean(state && state !== "published"),
        sourceJobId: string(job.shortcode) || detailId || "",
        metadata: {
          ...(state ? { state } : {}),
          ...(workplace ? { workplace } : {}),
          ...(typeof job.remote === "boolean" ? { remote: job.remote } : {}),
          ...(job.locations !== undefined ? { locations: job.locations } : {}),
        },
      };
    },
  },
];
const boardOf = (url: string) => {
  const parsed = URL.parse(url);
  if (!parsed) return null;
  for (const adapter of SOURCE_CAPABILITY_RULES) {
    const address = adapter.match(parsed);
    if (address) return { ...address, adapter };
  }
  return null;
};

export function hasAtsPostingDetailAdapter(url: string): boolean {
  return Boolean(boardOf(url)?.detail);
}

export async function collectAtsFeed(
  input: ListingSearchReader & {
    source: { id: string; label: string; url: string };
    onPage?: (cards: ListingCard[]) => Promise<void> | void;
    postedWithinCutoffMs?: number | null;
    postedWithinDays?: number | null;
    depth?: "quick" | "thorough";
    knownUrls?: (
      urls: readonly string[],
    ) => readonly string[] | Promise<readonly string[]>;
    seenUrls?: (
      cards: readonly ListingCard[],
    ) => readonly string[] | Promise<readonly string[]>;
    decideUndatedPagination?: (checkpoint: {
      progress: PaginationProgressFact;
      latestPageCards: readonly UndatedPaginationPageSample[];
      currentUrl: string;
      nextUrls: readonly string[];
    }) => Promise<UndatedPaginationDecision | null>;
  },
): Promise<SourceInventory | null> {
  const board = boardOf(input.source.url);
  if (!board || board.detail) return null;
  const cards = new Map<string, ListingCard>();
  const seenInRun = new Set<string>();
  const tracker = createPaginationWindowTracker({
    ...(input.postedWithinCutoffMs !== undefined
      ? { postedWithinCutoffMs: input.postedWithinCutoffMs }
      : {}),
    ...(input.postedWithinDays !== undefined
      ? { postedWithinDays: input.postedWithinDays }
      : {}),
    ...(input.depth ? { depth: input.depth } : {}),
    ...(board.adapter.listsOnlyActiveOpenings
      ? { listsOnlyActiveOpenings: true }
      : {}),
  });
  let pagesRead = 0,
    total: number | null = null;
  let stoppedAtBoundary = false;
  let stopNote: string | null = null;
  const issues = new Set<string>();
  // Listings an earlier page already returned; visible, never counted twice.
  const repeated = new Set<string>();
  for (let offset = 0; ; ) {
    input.signal?.throwIfAborted();
    const jsonQuery = board.adapter.query?.(offset),
      page = await input.readPage(board.adapter.listUrl(board), {
        signal: input.signal,
        ...(jsonQuery ? { jsonQuery } : {}),
      });
    pagesRead++;
    const data = object(JSON.parse(page.html)),
      rows = data[board.adapter.rows];
    if (!Array.isArray(rows))
      throw new Error("The public provider feed did not return its listings.");
    const reported = board.adapter.total(data, offset);
    if (reported !== undefined) {
      if (reported !== null && total !== null && reported !== total)
        issues.add(
          reported < total
            ? `The reported total shrank during pagination (${total}, then ${reported}).`
            : `The reported total grew during pagination (${total}, then ${reported}).`,
        );
      total = reported === null ? null : Math.max(total ?? 0, reported);
    }
    const observedAt = new Date().toISOString();
    const pageCardMap = new Map<string, ListingCard>();
    const freshUrls = new Set<string>();
    for (const value of rows as unknown[]) {
      const row = object(value),
        title = string(row.title);
      let facts: ReturnType<Adapter["card"]>;
      try {
        facts = board.adapter.card(data, row, board);
        const url = new URL(facts.url);
        if (
          !title.trim() ||
          !board.adapter.match(url)?.detail ||
          url.origin !== new URL(board.board).origin
        )
          throw new Error("Invalid listing title or URL.");
      } catch {
        issues.add("A malformed listing was skipped.");
        continue;
      }
      const previous = pageCardMap.get(facts.url) ?? cards.get(facts.url),
        location =
          previous?.locationHint && previous.locationHint !== facts.location
            ? [...new Set([previous.locationHint, facts.location])].join("; ")
            : facts.location;
      const postedAt = publicationDate(facts.postedAtText);
      const card: ListingCard = {
        url: facts.url,
        title,
        text: [title, location, facts.extra].filter(Boolean).join("\n"),
        cardFingerprint: fingerprint(title.trim().toLowerCase()),
        sourceId: input.source.id,
        sourceLabel: input.source.label,
        locationHint: location,
        ...(facts.company ? { companyHint: facts.company } : {}),
        ...(facts.id ? { sourceJobId: facts.id } : {}),
        ...(postedAt
          ? { postedAt }
          : facts.postedAtText
            ? {
                postedAtText: facts.postedAtText,
                postedAtObservedAt: observedAt,
              }
            : {}),
        ...(board.adapter.listsOnlyActiveOpenings
          ? { listsOnlyActiveOpenings: true }
          : {}),
      };
      pageCardMap.set(card.url, card);
      if (!seenInRun.has(card.url)) {
        seenInRun.add(card.url);
        freshUrls.add(card.url);
      } else if (!freshUrls.has(card.url)) repeated.add(card.url);
    }
    const pageCards = [...pageCardMap.values()];
    const freshRaw = pageCards.filter((card) => freshUrls.has(card.url));
    let knownSet: Set<string> | undefined;
    if (
      input.depth === "quick" &&
      (input.knownUrls || input.seenUrls) &&
      pageCards.length > 0
    ) {
      const urls = pageCards.map((card) => card.url);
      const [knownList, seenList] = await Promise.all([
        input.knownUrls ? input.knownUrls(urls) : [],
        input.seenUrls ? input.seenUrls(pageCards) : [],
      ]);
      knownSet = new Set([...knownList, ...seenList]);
    }
    const evaluation = tracker.evaluatePage(pageCards, knownSet);
    const keepUrls = new Set(evaluation.keepCards.map((card) => card.url));
    const freshInWindow = freshRaw.filter((card) => keepUrls.has(card.url));
    for (const card of evaluation.keepCards) cards.set(card.url, card);
    if (freshInWindow.length) await input.onPage?.(freshInWindow);
    offset += rows.length;
    if (evaluation.stopReason) {
      stoppedAtBoundary = true;
      stopNote = evaluation.stopNote;
      break;
    }
    const morePagesRemain =
      total !== null &&
      offset < total &&
      rows.length > 0 &&
      freshRaw.length > 0;
    if (
      morePagesRemain &&
      evaluation.isUndatedPage &&
      input.decideUndatedPagination &&
      evaluation.progress.consecutiveUndatedPages >=
        UNDATED_PAGINATION_CHECK_CADENCE &&
      evaluation.progress.consecutiveUndatedPages %
        UNDATED_PAGINATION_CHECK_CADENCE ===
        0
    ) {
      const decision = await invokeUndatedPaginationCheck(
        input.decideUndatedPagination,
        {
          progress: evaluation.progress,
          latestPageCards: pageCards.slice(0, 30).map((card) => ({
            title: card.title,
            ...(card.locationHint ? { location: card.locationHint } : {}),
          })),
          currentUrl: board.adapter.listUrl(board),
          nextUrls: [`${board.adapter.listUrl(board)}#offset=${offset}`],
        },
      );
      if (decision && !decision.continue) {
        stoppedAtBoundary = true;
        stopNote = decision.reason;
        break;
      }
    }
    if (total === null || offset >= total || !rows.length || !freshRaw.length)
      break;
  }
  if (total === null)
    issues.add(
      "The provider did not report a total; this page cannot prove complete coverage.",
    );
  const outsideWindowCount = tracker.outsideWindowCount;
  const complete =
    issues.size === 0 &&
    total !== null &&
    (stoppedAtBoundary || (seenInRun.size > 0 && seenInRun.size >= total));
  return {
    cards: [...cards.values()],
    lane: "http",
    provider: board.adapter.provider,
    pagesRead,
    complete,
    requiresBrowser: !complete,
    ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
    ...(stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
    ...(board.adapter.listsOnlyActiveOpenings
      ? { listsOnlyActiveOpenings: true }
      : {}),
    notes: [
      `${cards.size} distinct listings collected from ${pagesRead} public provider pages${total !== null ? `; ${total} reported by the site` : ""}; ${complete ? (stoppedAtBoundary ? "all in-window listings covered" : "all reported listings covered") : "coverage incomplete"}.`,
      ...(stopNote ? [stopNote] : []),
      ...(repeated.size
        ? [
            `${repeated.size} listing${repeated.size === 1 ? "" : "s"} appeared again on a later provider page and ${repeated.size === 1 ? "was" : "were"} counted once.`,
          ]
        : []),
      ...issues,
    ],
  };
}

export function atsProviderForAtsFeedUrl(url: string): string | null {
  return boardOf(url)?.adapter.provider ?? null;
}

export function isActiveOpeningsAtsFeedUrl(url: string): boolean {
  const board = boardOf(url);
  return Boolean(
    board && !board.detail && board.adapter.listsOnlyActiveOpenings,
  );
}

/** True when `url` is a board or posting URL on a recognized active-openings ATS adapter. */
export function isActiveOpeningsAtsPostingUrl(url: string): boolean {
  const board = boardOf(url);
  return Boolean(board?.adapter.listsOnlyActiveOpenings);
}

/**
 * Fetches one structured ATS posting over HTTP for Workday/Workable.
 * Returns null cleanly on unsupported URLs, HTTP 404/errors, non-JSON HTML,
 * or incomplete payloads so callers can fall back to the browser.
 */
export async function readAtsPostingDetail(
  input: ListingSearchReader,
  url: string,
  hints?: { companyHint?: string },
): Promise<StructuredAtsPosting | null> {
  const board = boardOf(url);
  if (!board?.detail) return null;
  try {
    const page = await input.readPage(board.adapter.detailUrl(board), {
      signal: input.signal,
    });
    const parsed: unknown = JSON.parse(page.html);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const facts = board.adapter.detail(
      parsed as Data,
      {
        url,
        ...(hints?.companyHint ? { companyHint: hints.companyHint } : {}),
      },
      board.detail,
    );
    if (!facts.title.trim() || (!facts.description.trim() && !facts.closed)) {
      return null;
    }
    const workModes: WorkMode[] = [
      ...(facts.remote ? (["remote"] as const) : []),
      ...(facts.hybrid ? (["hybrid"] as const) : []),
      ...(facts.onsite ? (["onsite"] as const) : []),
    ];
    return {
      provider: board.adapter.provider,
      requestedUrl: url,
      observedUrl: page.finalUrl,
      canonicalUrl: facts.canonicalUrl ?? url,
      applicationUrl: facts.applicationUrl ?? url,
      sourceJobId: facts.sourceJobId?.trim() || null,
      title: facts.title.trim(),
      company: facts.company.trim() || null,
      location: facts.location.trim(),
      locationDetails: facts.locationDetails,
      jobLocations: facts.jobLocations,
      metadata: facts.metadata ?? {},
      workModes,
      employmentType: facts.employmentType,
      department: facts.department,
      team: facts.team,
      salaryText: facts.salaryText,
      postedAt: publicationDate(facts.postedAt),
      description: facts.description.trim(),
      providerClosed: facts.closed,
    };
  } catch {
    input.signal?.throwIfAborted();
    return null;
  }
}

/** Only plausible cards need a full-body request. Provider facts avoid another model assessment. */
export async function readAtsListing(
  input: ListingSearchReader,
  card: ListingCard,
): Promise<ListingCard | null> {
  const detail = await readAtsPostingDetail(input, card.url, {
    ...(card.companyHint ? { companyHint: card.companyHint } : {}),
  });
  if (
    !detail ||
    !detail.title ||
    !detail.company ||
    !detail.description ||
    !compatibleTitles(detail.title, card.title)
  )
    return null;
  const jobLocations = detail.jobLocations ?? [];
  const extraLocationDetails = detail.locationDetails.filter(
    (label) => !jobLocations.includes(label),
  );
  return {
    ...card,
    title: detail.title,
    listingText: [
      detail.title,
      detail.company,
      detail.location,
      detail.description,
    ]
      .filter(Boolean)
      .join("\n\n"),
    closed: detail.providerClosed,
    ...(detail.sourceJobId ? { sourceJobId: detail.sourceJobId } : {}),
    providerFacts: {
      company: detail.company,
      location: detail.location,
      workModes: detail.workModes,
      employmentType: detail.employmentType,
      salaryText: detail.salaryText,
      applyUrl: detail.applicationUrl ?? card.url,
      postedAt: detail.postedAt,
      facts: {
        atsProvider: detail.provider,
        employerPosting: {
          pageUrl: detail.canonicalUrl,
          title: detail.title,
          jobLocations,
          company: detail.company,
          ...(detail.sourceJobId ? { sourceJobId: detail.sourceJobId } : {}),
          ...(extraLocationDetails.length
            ? { locationDetails: extraLocationDetails }
            : {}),
          ...(detail.workModes.length ? { workModes: detail.workModes } : {}),
          ...(detail.employmentType
            ? { employmentType: detail.employmentType }
            : {}),
          ...(detail.salaryText ? { salaryText: detail.salaryText } : {}),
          ...(detail.postedAt ? { postedAt: detail.postedAt } : {}),
          ...(Object.keys(detail.metadata).length
            ? { metadata: detail.metadata }
            : {}),
        },
      },
    },
  };
}

function compatibleTitles(a: string, b: string): boolean {
  const words = (value: string) =>
    new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const left = words(a),
    right = words(b);
  return (
    left.size > 0 &&
    right.size > 0 &&
    ([...left].every((word) => right.has(word)) ||
      [...right].every((word) => left.has(word)))
  );
}
