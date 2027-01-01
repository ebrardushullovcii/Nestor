import type { ListingCard, WorkMode } from "@nestor/contracts";
import { type PublicBoardRule, feedRowUrl } from "./board-rule";
import { matchPublicPosting } from "./public-boards";
import {
  feedHtmlToPlainText,
  extractCustomMetadata,
  feedWorkModes,
  feedSalary,
  extractStablePublishDate,
  isProviderBrandName,
} from "./posting-fields";
import type { readFeedEmployer } from "./feed-employer";
import { object, string } from "./feed-values";
import { fingerprint } from "../shared/job-identity";
import { extractPostingLocations } from "./posting-locations";

const FEED_CARDS_YIELD_BUDGET_MS = 8;

function yieldFeedParsingTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function formatMetadataValue(
  raw: unknown,
  seen: WeakSet<object> = new WeakSet(),
): string {
  if (typeof raw === "string") return raw.replace(/\s+/gu, " ").trim();
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  if (Array.isArray(raw)) {
    if (seen.has(raw)) return "";
    seen.add(raw);
    try {
      return raw
        .map((entry) => formatMetadataValue(entry, seen))
        .filter(Boolean)
        .join(", ");
    } finally {
      seen.delete(raw);
    }
  }
  if (raw && typeof raw === "object") {
    if (seen.has(raw)) return "";
    seen.add(raw);
    try {
      const record = raw as Record<string, unknown>;
      const entries = Object.entries(record).filter(
        ([, value]) => value !== null && value !== undefined,
      );
      if (!entries.length) return "";
      const nonIdEntries = entries.filter(
        ([key]) => !/^(?:id|uuid)$/iu.test(key),
      );
      const effective = nonIdEntries.length ? nonIdEntries : entries;
      const onlyEntry = effective.length === 1 ? effective[0] : undefined;
      if (onlyEntry) {
        const [onlyKey, onlyValue] = onlyEntry;
        if (/^(?:name|label|title|value|text)$/iu.test(onlyKey)) {
          return formatMetadataValue(onlyValue, seen);
        }
      }
      return effective
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, value]) => {
          const formatted = formatMetadataValue(value, seen);
          return formatted ? `${key}: ${formatted}` : "";
        })
        .filter(Boolean)
        .join(", ");
    } finally {
      seen.delete(raw);
    }
  }
  return "";
}

function formatCustomMetadataLines(job: Record<string, unknown>): string[] {
  if (!Array.isArray(job.metadata)) return [];
  const lines: string[] = [];
  for (const entry of job.metadata) {
    const item = object(entry);
    const name = string(item.name).trim();
    const raw = item.value;
    if (!name || raw === null || raw === undefined) continue;
    const formatted = formatMetadataValue(raw);
    if (formatted) lines.push(`${name}: ${formatted}`);
  }
  return lines;
}

function formatFeedCardText(input: {
  title: string;
  company: string;
  locationHint: string;
  workModes: readonly WorkMode[];
  workplaceType: string;
  department: string;
  team: string;
  employmentType: string;
  stablePublishedAt: string | null;
  applicationDeadline: string;
  salaryText: string | null;
  customMetadataLines: readonly string[];
  additional: string;
  hasListingText: boolean;
}): string {
  const title = input.title.trim();
  const lines: string[] = [title];
  const seen = new Set<string>([title.toLowerCase()]);
  const push = (line: string) => {
    const cleaned = line.trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(cleaned);
  };
  if (input.company) {
    push(`Company: ${input.company}`);
  }
  if (input.locationHint) {
    push(`Location: ${input.locationHint}`);
  }
  const workModeLabel =
    input.workplaceType.trim() || input.workModes.join(", ");
  if (workModeLabel) {
    push(`Work mode: ${workModeLabel}`);
  }
  if (input.department) {
    push(`Department: ${input.department}`);
  }
  if (
    input.team &&
    input.team.toLowerCase() !== input.department.toLowerCase()
  ) {
    push(`Team: ${input.team}`);
  }
  if (input.employmentType) {
    push(`Employment type: ${input.employmentType}`);
  }
  if (input.stablePublishedAt) {
    const isoDay = /^\d{4}-\d{2}-\d{2}/u.exec(input.stablePublishedAt)?.[0];
    if (isoDay) push(`Posted: ${isoDay}`);
  }
  if (input.applicationDeadline) {
    push(`Application deadline: ${input.applicationDeadline}`);
  }
  if (input.salaryText) {
    const salaryLine = input.salaryText
      .split("\n")
      .map((part) => part.trim())
      .filter(Boolean)
      .join(" — ");
    if (salaryLine) push(`Compensation: ${salaryLine}`);
  }
  for (const metaLine of input.customMetadataLines) {
    push(metaLine);
  }
  if (!input.hasListingText && input.additional) {
    push(input.additional);
  }
  return lines.join("\n");
}

function openingFields(job: Record<string, unknown>) {
  return {
    title: string(job.title) || string(job.text) || string(job.name),
    url: feedRowUrl(job),
    locationHint: extractPostingLocations(job).locationHint,
    salaryText: feedSalary(job),
    postedAt: extractStablePublishDate(job),
  };
}

/** Read a sample of other advertised roles from the same public board as a posting. */
export function employerOpeningsFeed(url: string) {
  const match = matchPublicPosting(url);
  if (!match) return null;
  const { adapter, board, postingId } = match;
  return {
    provider: adapter.provider,
    endpoint: adapter.endpoint.replace("{board}", encodeURIComponent(board)),
    parse(payload: unknown) {
      const rows = adapter.items ? object(payload)[adapter.items] : payload;
      if (!Array.isArray(rows))
        throw new Error("Unexpected public board response.");
      const openings = rows
        .map(object)
        .filter((job) => job.isListed !== false && String(job.id) !== postingId)
        .map(openingFields)
        .filter((role) => role.title && role.url && role.url !== url);
      return {
        openings,
        partial: adapter.pageSize > 0 && rows.length >= adapter.pageSize,
      };
    },
  };
}

/** The parts of a feed row that are the posting's own text. */
function postingTexts(job: Record<string, unknown>) {
  const opening = feedHtmlToPlainText(
    string(job.openingPlain) || string(job.opening),
  );
  const namedSections = [
    ["Requirements", feedHtmlToPlainText(string(job.requirements))],
    [
      string(job.key_responsibilities_header) || "Key responsibilities",
      feedHtmlToPlainText(string(job.key_responsibilities)),
    ],
    [
      string(job.skills_knowledge_expertise_header) ||
        "Skills, knowledge & expertise",
      feedHtmlToPlainText(string(job.skills_knowledge_expertise)),
    ],
    [
      string(job.benefits_header) || "Benefits",
      feedHtmlToPlainText(string(job.benefits)),
    ],
  ]
    .filter(([, content]) => Boolean(content))
    .map(([heading, content]) => [heading, content].filter(Boolean).join("\n"))
    .join("\n\n");
  const sections = [
    Array.isArray(job.lists)
      ? job.lists
          .flatMap((value) => {
            const section = object(value);
            const content = feedHtmlToPlainText(string(section.content));
            return content
              ? [[string(section.text), content].filter(Boolean).join("\n")]
              : [];
          })
          .join("\n\n")
      : "",
    namedSections,
  ]
    .filter(Boolean)
    .join("\n\n");
  const body = feedHtmlToPlainText(
    string(job.content) ||
      string(job.descriptionHtml) ||
      string(job.descriptionPlain) ||
      string(job.description),
  );
  const additional = feedHtmlToPlainText(
    string(job.additionalPlain) || string(job.additional),
  );
  return { opening, sections, body, additional };
}

export async function feedCards(
  rows: readonly unknown[],
  source: { id: string; label: string },
  { company: boardCompany }: Awaited<ReturnType<typeof readFeedEmployer>>,
  adapter: PublicBoardRule,
  signal?: AbortSignal,
): Promise<ListingCard[]> {
  const { provider, listsOnlyActiveOpenings } = adapter;
  const result: ListingCard[] = [];
  let sliceStart = performance.now();
  let processed = 0;
  for (const row of rows) {
    const job = object(row);
    if (job.isListed === false) continue;
    const status = string(job.status).toLowerCase();
    if (status && status !== "published") continue;
    if (
      processed > 0 &&
      performance.now() - sliceStart >= FEED_CARDS_YIELD_BUDGET_MS
    ) {
      await yieldFeedParsingTurn();
      signal?.throwIfAborted();
      sliceStart = performance.now();
    }
    processed += 1;
    const categories = object(job.categories);
    const rawRowCompany = (
      string(job.company_name) || string(object(job.company).name)
    ).trim();
    const company =
      rawRowCompany && (adapter.xml || !isProviderBrandName(rawRowCompany))
        ? rawRowCompany
        : boardCompany;
    const title = (
      string(job.title) ||
      string(job.text) ||
      string(job.name)
    ).trim();
    const url = feedRowUrl(job);
    const { jobLocations, locationDetails, locationHint, offices } =
      extractPostingLocations(job);
    const extraLocationDetails = locationDetails.filter(
      (label) => !jobLocations.includes(label),
    );
    const metadata = extractCustomMetadata(job, offices);
    const salaryText = feedSalary(job);
    const postedAt = extractStablePublishDate(job);
    const workModes = feedWorkModes(job);
    const department =
      string(job.department).trim() ||
      string(categories.department).trim() ||
      (Array.isArray(job.departments)
        ? job.departments
            .map((entry) => string(object(entry).name).trim())
            .filter(Boolean)
            .join(", ")
        : "");
    const team = string(job.team).trim() || string(categories.team).trim();
    const employmentType =
      string(job.employmentType).trim() ||
      string(job.employment_type_text).trim() ||
      string(job.employment_type).trim() ||
      string(job.employment_type_code).trim() ||
      string(object(job.type).name).trim() ||
      string(categories.commitment).trim();
    const { opening, sections, body, additional } = postingTexts(job);
    // Header and footer text alone are a card. Read the posting itself.
    const listingText =
      body || sections
        ? [title, locationHint, opening, body, sections, additional]
            .filter(Boolean)
            .join("\n\n")
        : undefined;
    if (!title || !url || !/^https?:/u.test(url))
      throw new Error("Provider returned an invalid listing URL or title.");
    const applicationDeadline =
      string(job.application_deadline).trim() ||
      string(job.applicationDeadline).trim() ||
      string(job.valid_through).trim() ||
      string(job.validThrough).trim();
    const text = formatFeedCardText({
      title,
      company,
      locationHint,
      workModes,
      workplaceType: string(job.workplaceType),
      department,
      team,
      employmentType,
      stablePublishedAt: postedAt,
      applicationDeadline,
      salaryText,
      customMetadataLines: formatCustomMetadataLines(job),
      additional,
      hasListingText: Boolean(listingText),
    });
    result.push({
      url,
      title,
      text,
      ...(locationHint ? { locationHint } : {}),
      ...(postedAt ? { postedAt } : {}),
      ...(listsOnlyActiveOpenings ? { listsOnlyActiveOpenings: true } : {}),
      ...(listingText ? { listingText } : {}),
      cardFingerprint: fingerprint(title.trim().toLowerCase()),
      ...(listingText && company
        ? {
            providerFacts: {
              company,
              location: locationHint,
              workModes,
              employmentType: employmentType || null,
              salaryText,
              applyUrl:
                string(job.applyUrl) || string(job.careers_apply_url) || null,
              postedAt,
              facts: {
                atsProvider: provider,
                employerPosting: {
                  pageUrl: url,
                  title,
                  jobLocations,
                  company,
                  ...(typeof job.id === "string" || typeof job.id === "number"
                    ? { sourceJobId: String(job.id) }
                    : {}),
                  ...(extraLocationDetails.length
                    ? { locationDetails: extraLocationDetails }
                    : {}),
                  ...(workModes.length ? { workModes } : {}),
                  ...(employmentType ? { employmentType } : {}),
                  ...(salaryText ? { salaryText } : {}),
                  ...(postedAt ? { postedAt } : {}),
                  ...(Object.keys(metadata).length ? { metadata } : {}),
                },
              },
            },
          }
        : {}),
      sourceId: source.id,
      sourceLabel: source.label,
      ...(typeof job.id === "string" || typeof job.id === "number"
        ? { sourceJobId: String(job.id) }
        : {}),
    });
  }
  return result;
}
