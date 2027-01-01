import type { WorkMode } from "@nestor/contracts";
import { htmlToPlainText } from "../html/html-to-text";
import { SOURCE_CAPABILITY_RULES } from "./public-boards";
import { object, string } from "./feed-values";
import { publicationDate } from "../shared/posting-dates";
import { formatCountryCode } from "./posting-locations";

export function feedHtmlToPlainText(value: string): string {
  return value ? htmlToPlainText(value) : "";
}

export function extractCustomMetadata(
  job: Record<string, unknown>,
  offices: ReadonlyArray<{ name: string; location: string }>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (Array.isArray(job.metadata)) {
    const custom: Record<string, unknown> = {};
    for (const entry of job.metadata) {
      const item = object(entry);
      const name = string(item.name).trim();
      if (name && item.value !== null && item.value !== undefined) {
        custom[name] = item.value;
      }
    }
    if (Object.keys(custom).length > 0) result.customMetadata = custom;
  }
  if (offices.length > 0) result.offices = offices;
  const workplaceType = string(job.workplaceType) || string(job.workplace_type);
  if (workplaceType) result.workplaceType = workplaceType;
  if (typeof job.isRemote === "boolean") result.isRemote = job.isRemote;
  if (string(job.country))
    result.country = formatCountryCode(string(job.country));
  if (Array.isArray(job.departments)) {
    const depts = job.departments
      .map((entry) => string(object(entry).name).trim())
      .filter(Boolean);
    if (depts.length > 0) result.departments = depts;
  }
  if (job.compensation && typeof job.compensation === "object") {
    result.compensation = job.compensation;
  }
  const requisitionId =
    string(job.requisition_id).trim() || string(job.requisitionId).trim();
  if (requisitionId) result.requisitionId = requisitionId;
  const applicationDeadline =
    string(job.application_deadline).trim() ||
    string(job.applicationDeadline).trim() ||
    string(job.deadline_at).trim() ||
    string(job.valid_through).trim() ||
    string(job.validThrough).trim();
  if (applicationDeadline) result.applicationDeadline = applicationDeadline;
  const updatedAt = string(job.updated_at).trim();
  if (updatedAt) result.updatedAt = updatedAt;
  return result;
}

export function feedWorkModes(job: Record<string, unknown>): WorkMode[] {
  switch (
    (string(job.workplaceType) || string(job.workplace_type)).toLowerCase()
  ) {
    case "hybrid":
      return ["hybrid"];
    case "remote":
      return ["remote"];
    case "onsite":
    case "on-site":
    case "on_site":
      return ["onsite"];
    default: {
      const modes: WorkMode[] = [];
      if (
        job.isRemote === true ||
        job.remote === true ||
        object(job.location).is_remote === true
      )
        modes.push("remote");
      if (job.hybrid === true) modes.push("hybrid");
      if (job.on_site === true || job.onsite === true) modes.push("onsite");
      return modes;
    }
  }
}

function formatCompensationComponent(entry: unknown): string {
  const item = object(entry);
  const label = (
    string(item.label) ||
    string(item.compensationType) ||
    string(item.summary)
  ).trim();
  const min =
    typeof item.minValue === "number" && Number.isFinite(item.minValue)
      ? String(item.minValue)
      : "";
  const max =
    typeof item.maxValue === "number" && Number.isFinite(item.maxValue)
      ? String(item.maxValue)
      : "";
  const bounds =
    min && max ? (min === max ? min : `${min}–${max}`) : min || max;
  const currency = string(item.currencyCode || item.currency).trim();
  const interval = string(item.interval).trim();
  const valuePart = [
    min && max ? "" : min ? "From" : max ? "Up to" : "",
    currency,
    bounds,
    interval ? `(${interval})` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (label && valuePart) return `${label}: ${valuePart}`;
  return valuePart || label;
}

function formatItemizedCompensation(
  compensation: Record<string, unknown>,
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const pushLine = (line: string) => {
    const cleaned = line.trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(cleaned);
  };
  if (Array.isArray(compensation.summaryComponents)) {
    for (const component of compensation.summaryComponents) {
      pushLine(formatCompensationComponent(component));
    }
  }
  if (Array.isArray(compensation.compensationTiers)) {
    for (const tier of compensation.compensationTiers) {
      const tierObj = object(tier);
      const tierTitle = string(tierObj.title).trim();
      const tierParts = Array.isArray(tierObj.components)
        ? tierObj.components
            .map((component) => formatCompensationComponent(component))
            .filter(Boolean)
        : [];
      const tierSummary = string(tierObj.tierSummary).trim();
      if (tierSummary) {
        pushLine(tierTitle ? `${tierTitle}: ${tierSummary}` : tierSummary);
      } else if (tierParts.length > 0) {
        const joined = tierParts.join("; ");
        pushLine(
          tierTitle && tierParts.length > 1
            ? `${tierTitle}: ${joined}`
            : joined,
        );
      }
    }
  }
  return lines;
}

export function feedSalary(job: Record<string, unknown>): string | null {
  const rawSalaryObj =
    job.salary && typeof job.salary === "object" ? object(job.salary) : {};
  const range =
    job.salaryRange && typeof job.salaryRange === "object"
      ? object(job.salaryRange)
      : rawSalaryObj;
  const min =
    typeof range.min === "number" && Number.isFinite(range.min)
      ? String(range.min)
      : "";
  const max =
    typeof range.max === "number" && Number.isFinite(range.max)
      ? String(range.max)
      : "";
  const bounds =
    min && max ? (min === max ? min : min + "–" + max) : min || max;
  const interval = (string(range.interval) || string(range.period)).replace(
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
  const note = feedHtmlToPlainText(
    string(job.salaryDescriptionPlain) ||
      string(job.salaryDescription) ||
      string(range.description) ||
      (typeof job.salary === "string" ? job.salary : "") ||
      (typeof job.compensation === "string" ? job.compensation : "") ||
      string(compensation.compensationTierSummary) ||
      string(compensation.scrapeableCompensationSalarySummary),
  );
  const itemized = formatItemizedCompensation(compensation);
  const parts = [amount, note].filter(Boolean);
  if (!parts.length && itemized.length) {
    parts.push(...itemized);
  } else if (parts.length && itemized.length) {
    // Keep non-salary itemized components (e.g. equity/bonus) when a top-level
    // summary omits them, without duplicating the base range or leaking tier IDs.
    const existing = parts.join(" ").toLowerCase();
    for (const line of itemized) {
      const label = line.split(":")[0]?.trim().toLowerCase() ?? "";
      const isBaseOnly =
        label === "base salary" || label === "salary" || label === "";
      if (!isBaseOnly && !existing.includes(label)) {
        parts.push(line);
      }
    }
  }
  return parts.join("\n") || null;
}

export function extractPostingBody(job: Record<string, unknown>): string {
  const opening = feedHtmlToPlainText(
    string(job.openingPlain) || string(job.opening),
  );
  const body = feedHtmlToPlainText(
    string(job.content) ||
      string(job.descriptionHtml) ||
      string(job.descriptionPlain) ||
      string(job.description),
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
  const additional = feedHtmlToPlainText(
    string(job.additionalPlain) || string(job.additional),
  );
  // Require substantive primary posting content; supplemental footer/EEO text
  // alone must fall back to a live browser read.
  if (!opening && !body && !sections) return "";
  return [opening, body, sections, additional].filter(Boolean).join("\n\n");
}

export function extractStablePublishDate(
  job: Record<string, unknown>,
): string | null {
  const publishedAt =
    publicationDate(string(job.first_published)) ??
    publicationDate(string(job.publishedAt)) ??
    publicationDate(string(job.published_at)) ??
    publicationDate(string(job.published_date));
  if (publishedAt) return publishedAt;
  if (typeof job.createdAt === "number" && Number.isFinite(job.createdAt)) {
    return new Date(job.createdAt).toISOString();
  }
  return null;
}

export function isProviderBrandName(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return SOURCE_CAPABILITY_RULES.some((rule) => rule.provider === normalized);
}
