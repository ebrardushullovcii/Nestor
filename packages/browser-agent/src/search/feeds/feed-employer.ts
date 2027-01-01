import type { ListingSearchReader } from "@nestor/contracts";
import { readFailure } from "./feed-values";
import { type PublicBoardRule, scriptJson } from "./board-rule";
import { publicBoardFeed } from "./public-boards";
import { feedHtmlToPlainText, isProviderBrandName } from "./posting-fields";
import { object, string } from "./feed-values";

function extractEmployerFromTitle(rawTitle: string): string {
  const firstLine = feedHtmlToPlainText(rawTitle).split("\n")[0]?.trim() ?? "";
  if (/^(?:Jobs|Careers)\s+(?:at|@)$/iu.test(firstLine)) return "";
  const prefixMatch = /^(?:Jobs|Careers)\s+(?:at|@)\s+(.+)$/iu.exec(firstLine);
  if (prefixMatch?.[1]) {
    return prefixMatch[1]
      .replace(/\s*[|–-]\s*[^|–-]*(?:Jobs|Careers)\s*$/iu, "")
      .trim();
  }
  return firstLine.replace(/\s*(?:[|–-]\s*)?(?:Jobs|Careers)\s*$/iu, "").trim();
}

function extractEmployerFromHtml(html: string): string {
  const appData = object(scriptJson(html, "window.__appData"));
  const organization = object(appData.organization);
  const orgName = string(organization.name).trim();
  if (orgName && !isProviderBrandName(orgName)) return orgName;
  const titleMatch =
    /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "";
  const fromTitle = extractEmployerFromTitle(titleMatch);
  return fromTitle && !isProviderBrandName(fromTitle) ? fromTitle : "";
}

/**
 * The employer name is optional evidence. A hosted board or metadata page
 * that fails must not discard listings its working public feed returned.
 */
export async function readFeedEmployer(
  input: ListingSearchReader,
  boardUrl: string,
  metadata: string | null,
): Promise<{
  company: string;
  companyEvidence: string;
  unavailable?: { url: string; outcome: string };
}> {
  const url = metadata ?? boardUrl;
  try {
    if (metadata) {
      const companyEvidence = (
        await input.readPage(metadata, { signal: input.signal })
      ).html;
      const company = string(object(JSON.parse(companyEvidence)).name).trim();
      return {
        company: company && !isProviderBrandName(company) ? company : "",
        companyEvidence,
      };
    }
    const html = (await input.readPage(boardUrl, { signal: input.signal }))
      .html;
    const titleEvidence =
      /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "";
    const company = extractEmployerFromHtml(html);
    return { company, companyEvidence: titleEvidence || company };
  } catch (error) {
    input.signal?.throwIfAborted();
    return {
      company: "",
      companyEvidence: "",
      unavailable: { url, outcome: readFailure(error) },
    };
  }
}

/**
 * Reads the real employer display name for a public ATS board URL from the
 * board's metadata endpoint (e.g. Greenhouse board JSON) or hosted board page
 * (e.g. Ashby `window.__appData.organization.name` or `<title>`), returning
 * null when unavailable or generic.
 */
export async function readPublicBoardEmployerName(
  input: ListingSearchReader,
  boardUrl: string,
): Promise<string | null> {
  const feed = publicBoardFeed(boardUrl);
  if (!feed) return null;
  const { company } = await readFeedEmployer(input, boardUrl, feed.metadata);
  const trimmed = company.trim();
  return trimmed && !isProviderBrandName(trimmed) ? trimmed : null;
}

/**
 * When the provider's own page for this board failed, read one hosted posting
 * page so each card carries what the hosted pages answered, not a guess. If
 * that page fails too, the provider's embed mode for the same posting is the
 * working page and form, and it names the employer.
 */
export async function hostedPageEvidence(
  input: ListingSearchReader,
  unavailable: { url: string; outcome: string },
  rule: PublicBoardRule,
  sample: { url: string; id: string },
) {
  let posting = "loaded";
  let embedded: {
    company: string;
    careersPage: string | null;
    url: string;
  } | null = null;
  try {
    await input.readPage(sample.url, { signal: input.signal });
  } catch (error) {
    input.signal?.throwIfAborted();
    posting = `answered ${readFailure(error)}`;
    if (rule.embedded && sample.id) {
      const url = rule.embedded.url(sample.url);
      try {
        const page = await input.readPage(url, { signal: input.signal });
        const facts = rule.embedded.read(page.html, sample.id);
        if (facts) embedded = { ...facts, url };
      } catch {
        input.signal?.throwIfAborted();
      }
    }
  }
  const careers = embedded?.careersPage
    ? ` The employer's own careers page, as the provider names it: ${embedded.careersPage}.`
    : "";
  // No clock in card text: it keys screening and stored card evidence, so the
  // same observation on a later search must not look like a changed card.
  return {
    embedded,
    card: (cardUrl: string) =>
      embedded && rule.embedded
        ? `Provider hosted page check when this listing was collected: ${unavailable.url} answered ${unavailable.outcome}; sampled posting page ${sample.url} ${posting}. The provider serves this board's postings and application forms in its embed mode, so this listing links there instead of its hosted page ${cardUrl}.${careers}`
        : `Provider hosted page check when this listing was collected: ${unavailable.url} answered ${unavailable.outcome}; sampled posting page ${sample.url} ${posting}. This listing was read from the provider's public job feed.`,
    note: `The provider page ${unavailable.url} answered ${unavailable.outcome}, so the employer name was not read from it; listings were read from the public job feed. A sampled hosted posting page ${sample.url} ${posting}.${embedded ? ` The provider's embed mode served that posting at ${embedded.url} and named the employer ${embedded.company}; each listing links its page and application form there.${careers}` : ""}`,
  };
}
