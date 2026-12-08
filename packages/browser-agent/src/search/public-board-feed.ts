import type {
  IndexPageLog,
  ListingCard,
  ListingSearchReader,
  SourceInventory,
  WorkMode,
} from "@nestor/contracts";
import { htmlToPlainText } from "./listing-detail-extraction";
import { collectAtsFeed } from "./ats-public-feed";
import { fingerprint } from "./listing-html";
import { createPaginationWindowTracker } from "./pagination-exhaustion";

/** Provider protocols live here; orchestration never contains individual board rules. */
const SOURCE_CAPABILITY_RULES = [
  {
    provider: "greenhouse",
    hosts: [
      "boards.greenhouse.io",
      "job-boards.greenhouse.io",
      "boards.eu.greenhouse.io",
      "job-boards.eu.greenhouse.io",
    ],
    endpoint:
      "https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true",
    metadata: "https://boards-api.greenhouse.io/v1/boards/{board}",
    items: "jobs",
    pageSize: 0,
  },
  {
    provider: "lever",
    hosts: ["jobs.lever.co"],
    endpoint:
      "https://api.lever.co/v0/postings/{board}?mode=json&limit=250&skip=0",
    metadata: null,
    items: null,
    pageSize: 250,
  },
  {
    provider: "lever",
    hosts: ["jobs.eu.lever.co"],
    endpoint:
      "https://api.eu.lever.co/v0/postings/{board}?mode=json&limit=250&skip=0",
    metadata: null,
    items: null,
    pageSize: 250,
  },
  {
    provider: "ashby",
    hosts: ["jobs.ashbyhq.com"],
    endpoint:
      "https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true",
    metadata: null,
    items: "jobs",
    pageSize: 0,
  },
];

export function publicBoardFeed(url: string) {
  const parsed = new URL(url),
    parts = parsed.pathname.split("/").filter(Boolean),
    token = parts[0];
  if (parts.length !== 1) return null;
  const adapter = SOURCE_CAPABILITY_RULES.find((rule) =>
    rule.hosts.includes(parsed.hostname),
  );
  if (!token || !adapter) return null;
  return {
    ...adapter,
    url: adapter.endpoint.replace("{board}", encodeURIComponent(token)),
    metadata:
      adapter.metadata?.replace("{board}", encodeURIComponent(token)) ?? null,
  };
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const string = (value: unknown): string =>
  typeof value === "string" ? value : "";

function feedWorkModes(job: Record<string, unknown>): WorkMode[] {
  switch (string(job.workplaceType).toLowerCase()) {
    case "hybrid":
      return ["hybrid"];
    case "remote":
      return ["remote"];
    case "onsite":
    case "on-site":
      return ["onsite"];
    default:
      return job.isRemote === true ? ["remote"] : [];
  }
}

function feedSalary(job: Record<string, unknown>): string | null {
  const range = object(job.salaryRange);
  const min = typeof range.min === "number" ? String(range.min) : "";
  const max = typeof range.max === "number" ? String(range.max) : "";
  const bounds =
    min && max ? (min === max ? min : min + "–" + max) : min || max;
  const interval = string(range.interval).replace(
    /^per-(hour|day|week|month|year)(?:-salary|-wage)?$/u,
    "per $1",
  );
  const amount = bounds
    ? [
        min && max ? "" : min ? "From" : "Up to",
        string(range.currency),
        bounds,
        interval,
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  const compensation = object(job.compensation);
  const note = htmlToPlainText(
    string(job.salaryDescriptionPlain) ||
      string(job.salaryDescription) ||
      string(range.description) ||
      string(compensation.compensationTierSummary) ||
      string(compensation.scrapeableCompensationSalarySummary),
  );
  return [amount, note].filter(Boolean).join("\n") || null;
}

async function readFeedEmployer(
  input: ListingSearchReader,
  boardUrl: string,
  metadata: string | null,
) {
  const companyEvidence = metadata
    ? (await input.readPage(metadata, { signal: input.signal })).html
    : ((await input.readPage(boardUrl, { signal: input.signal })).html.match(
        /<title\b[^>]*>([\s\S]*?)<\/title>/iu,
      )?.[1] ?? "");
  const company = metadata
    ? string(object(JSON.parse(companyEvidence)).name)
    : htmlToPlainText(companyEvidence)
        .split("\n")[0]
        ?.replace(/\s*(?:[|–-]\s*)?(?:Jobs|Careers)\s*$/iu, "")
        .trim();
  return { company, companyEvidence };
}

function feedCards(
  rows: readonly unknown[],
  source: { id: string; label: string },
  { company, companyEvidence }: Awaited<ReturnType<typeof readFeedEmployer>>,
): ListingCard[] {
  return rows
    .filter((row) => object(row).isListed !== false)
    .map((row) => {
      const job = object(row),
        categories = object(job.categories),
        location = object(job.location);
      const title = string(job.title) || string(job.text);
      const url =
        string(job.absolute_url) || string(job.hostedUrl) || string(job.jobUrl);
      const sections = Array.isArray(job.lists)
        ? job.lists
            .flatMap((value) => {
              const section = object(value);
              const content = htmlToPlainText(string(section.content));
              return content
                ? [[string(section.text), content].filter(Boolean).join("\n")]
                : [];
            })
            .join("\n\n")
        : "";
      const body = htmlToPlainText(
        string(job.content) ||
          string(job.descriptionHtml) ||
          string(job.descriptionPlain) ||
          string(job.description),
      );
      const additional = htmlToPlainText(
        string(job.additionalPlain) || string(job.additional),
      );
      const primaryLocation =
        string(location.name) ||
        string(job.location) ||
        string(categories.location);
      const otherLocations = [
        ...(Array.isArray(categories.allLocations)
          ? categories.allLocations.map(string)
          : []),
        ...(Array.isArray(job.secondaryLocations)
          ? job.secondaryLocations.map((entry) =>
              string(object(entry).location),
            )
          : []),
      ];
      const locationHint = [
        ...new Set(
          [primaryLocation, ...otherLocations]
            .map((place) => place.trim())
            .filter(Boolean),
        ),
      ].join(" / ");
      const salaryText = feedSalary(job);
      const firstPublished = Date.parse(string(job.first_published));
      const postedAt = Number.isFinite(firstPublished)
        ? new Date(firstPublished).toISOString()
        : string(job.publishedAt) ||
          (typeof job.createdAt === "number"
            ? new Date(job.createdAt).toISOString()
            : null);
      // Header and footer text alone are a card. Read the posting itself.
      const listingText =
        body || sections
          ? [title, locationHint, body, sections, additional]
              .filter(Boolean)
              .join("\n\n")
          : undefined;
      if (!title || !url || !/^https?:/u.test(url))
        throw new Error("Provider returned an invalid listing URL or title.");
      const text = JSON.stringify({
        id: job.id,
        title,
        location: job.location,
        categories,
        workplaceType: job.workplaceType,
        employmentType: job.employmentType,
        compensation: job.compensation,
        ...(salaryText ? { salaryText } : {}),
        companyEvidence,
        ...(!listingText && additional ? { additional } : {}),
      });
      return {
        url,
        title,
        text,
        ...(postedAt ? { postedAt } : {}),
        ...(listingText ? { listingText } : {}),
        cardFingerprint: fingerprint(title.trim().toLowerCase()),
        ...(listingText &&
        company &&
        !/^(?:greenhouse|lever|ashby)$/iu.test(company)
          ? {
              providerFacts: {
                company,
                location: locationHint,
                workModes: feedWorkModes(job),
                employmentType:
                  string(job.employmentType) ||
                  string(categories.commitment) ||
                  null,
                salaryText,
                applyUrl: string(job.applyUrl) || null,
                postedAt,
              },
            }
          : {}),
        sourceId: source.id,
        sourceLabel: source.label,
        ...(typeof job.id === "string" || typeof job.id === "number"
          ? { sourceJobId: String(job.id) }
          : {}),
      };
    });
}

export async function collectPublicFeed(
  input: ListingSearchReader & {
    source: { id: string; label: string; url: string };
    onPage?: (cards: ListingCard[]) => Promise<void> | void;
    pageLog?: IndexPageLog;
    postedWithinCutoffMs?: number | null;
    postedWithinDays?: number | null;
    depth?: "quick" | "thorough";
    knownUrls?: (
      urls: readonly string[],
    ) => readonly string[] | Promise<readonly string[]>;
    seenUrls?: (
      cards: readonly ListingCard[],
    ) => readonly string[] | Promise<readonly string[]>;
  },
): Promise<SourceInventory | null> {
  const ats = await collectAtsFeed(input);
  if (ats) return ats;
  const feed = publicBoardFeed(input.source.url);
  if (!feed) return null;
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
  });
  let employer: Awaited<ReturnType<typeof readFeedEmployer>> | undefined;
  let pagesRead = 0;
  let resumed = false;
  let next: string | null = feed.url;
  let incomplete: string | null = null;
  let cutShort = false;
  let stoppedAtBoundary = false;
  let stopNote: string | null = null;
  try {
    while (next) {
      input.signal?.throwIfAborted();
      const current: string = next;
      const earlier = input.pageLog?.links(current);
      if (earlier) {
        resumed = true;
        next = earlier[0] ?? null;
        continue;
      }
      const page = await input.readPage(current, { signal: input.signal });
      pagesRead++;
      const payload: unknown = JSON.parse(page.html);
      const rows = feed.items ? object(payload)[feed.items] : payload;
      if (!Array.isArray(rows))
        throw new Error("Provider feed did not return a jobs array.");
      if (rows.length && !employer) {
        employer = await readFeedEmployer(
          input,
          input.source.url,
          feed.metadata,
        );
        pagesRead++;
      }
      const pageCards = employer ? feedCards(rows, input.source, employer) : [];
      const freshRaw = pageCards.filter((card) => !seenInRun.has(card.url));
      if (pageCards.length && !freshRaw.length) {
        incomplete = "The provider returned a page of listings already read.";
        break;
      }
      for (const card of freshRaw) seenInRun.add(card.url);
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
      const freshCards = freshRaw.filter((card) => keepUrls.has(card.url));
      if (freshCards.length) await input.onPage?.(freshCards);
      for (const card of evaluation.keepCards) cards.set(card.url, card);
      let nextCursor: string | null = null;
      if (feed.pageSize && rows.length === feed.pageSize) {
        const pageUrl = new URL(current);
        const offset = Number(pageUrl.searchParams.get("skip"));
        pageUrl.searchParams.set("skip", String(offset + rows.length));
        nextCursor = pageUrl.href;
      }
      // Record the true outgoing cursor even on a boundary stop so a later
      // Thorough pass reusing pageLog continues cleanly past the stopped page.
      if (seenInRun.size || resumed)
        input.pageLog?.record(current, current, nextCursor ? [nextCursor] : []);
      if (evaluation.stopReason) {
        stoppedAtBoundary = true;
        stopNote = evaluation.stopNote;
        next = null;
      } else {
        next = nextCursor;
      }
    }
  } catch (error) {
    input.signal?.throwIfAborted();
    if (!seenInRun.size && !resumed) throw error;
    incomplete =
      (error instanceof Error ? error.message : String(error)) ||
      "The next provider page could not be read.";
    cutShort = true;
  }
  const outsideWindowCount = tracker.outsideWindowCount;
  const complete =
    !incomplete && (seenInRun.size > 0 || outsideWindowCount > 0 || resumed);
  return {
    cards: [...cards.values()],
    lane: "http",
    provider: feed.provider,
    pagesRead,
    complete,
    ...(resumed ? { resumed: true } : {}),
    requiresBrowser: !complete,
    ...(cutShort ? { cutShort: true } : {}),
    ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
    ...(stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
    notes: [
      `${cards.size} listings collected from the public provider feed; ${complete ? (stoppedAtBoundary ? "all in-window listings covered" : "all reported listings covered") : (incomplete ?? "coverage incomplete: no listings were read")}.`,
      ...(stopNote ? [stopNote] : []),
    ],
  };
}
