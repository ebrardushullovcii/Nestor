import type {
  ListingCard,
  ListingSearchReader,
  SourceInventory,
  WorkMode,
} from "@nestor/contracts";
import { htmlToPlainText } from "./listing-detail-extraction";
import { collectAtsFeed } from "./ats-public-feed";
import { fingerprint } from "./listing-html";

/** Provider protocols live here; orchestration never contains individual board rules. */
const SOURCE_CAPABILITY_RULES = [
  {
    provider: "greenhouse",
    hosts: ["boards.greenhouse.io", "job-boards.greenhouse.io"],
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

export async function collectPublicFeed(
  input: ListingSearchReader & {
    source: { id: string; label: string; url: string };
    onPage?: (cards: ListingCard[]) => Promise<void> | void;
  },
): Promise<SourceInventory | null> {
  const ats = await collectAtsFeed(input);
  if (ats) return ats;
  const feed = publicBoardFeed(input.source.url);
  if (!feed) return null;
  const rows: unknown[] = [];
  let pagesRead = 0;
  let next: string | null = feed.url;
  while (next) {
    const page = await input.readPage(next, { signal: input.signal });
    pagesRead++;
    const payload: unknown = JSON.parse(page.html),
      root = object(payload);
    const items: unknown = feed.items ? root[feed.items] : payload;
    if (!Array.isArray(items))
      throw new Error("Provider feed did not return a jobs array.");
    rows.push(...(items as unknown[]));
    if (feed.pageSize && items.length === feed.pageSize) {
      const pageUrl: URL = new URL(next);
      pageUrl.searchParams.set("skip", String(rows.length));
      next = pageUrl.href;
    } else next = null;
  }
  const companyEvidence = feed.metadata
    ? (await input.readPage(feed.metadata, { signal: input.signal })).html
    : ((
        await input.readPage(input.source.url, { signal: input.signal })
      ).html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/iu)?.[1] ?? "");
  const company = feed.metadata
    ? string(object(JSON.parse(companyEvidence)).name)
    : htmlToPlainText(companyEvidence)
        .split("\n")[0]
        ?.replace(/\s*(?:[|–-]\s*)?(?:Jobs|Careers)\s*$/iu, "")
        .trim();
  pagesRead++;
  const cards = rows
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
                postedAt:
                  string(job.publishedAt) ||
                  (typeof job.createdAt === "number"
                    ? new Date(job.createdAt).toISOString()
                    : null),
              },
            }
          : {}),
        sourceId: input.source.id,
        sourceLabel: input.source.label,
        ...(typeof job.id === "string" || typeof job.id === "number"
          ? { sourceJobId: String(job.id) }
          : {}),
      };
    });
  await input.onPage?.(cards);
  return {
    cards,
    lane: "http",
    provider: feed.provider,
    pagesRead,
    complete: cards.length > 0,
    notes: [
      `${cards.length} listings collected from the public provider feed; ${cards.length ? "all reported listings covered" : "coverage incomplete: no listings were read"}.`,
    ],
  };
}
