import { z } from "zod";
import type { FoundJob, ReadListingResult } from "@nestor/contracts";
import { ask } from "../model/ask-model";
import type { ReadListingsInput } from "./listing-page";
import type { PreparedRead, SourceChromeMap } from "./source-chrome";
import { fieldsSchema, toFoundJob } from "./found-job";
import {
  encodePageTextWithShared,
  intersectSharedLinks,
  sharePageText,
  splitLinksOnEveryPage,
  splitLinksWithShared,
} from "../model/shared-page-text";

/** The pages of one request, with what they share sent once at the front. */
function pageReadInput(
  input: ReadListingsInput,
  chromeMap: SourceChromeMap,
  batch: readonly PreparedRead[],
) {
  const chromeKey = batch[0]?.chromeKey;
  const chrome = chromeKey ? chromeMap.get(chromeKey) : undefined;
  const batchPageTexts = batch.map((item) => item.pageText);
  const batchLinks = batch.map((item) => item.links);

  let text: {
    shared: string[];
    pages: Array<string | Array<string | number>>;
  };
  if (chrome?.sharedText.length) {
    const encoded = batchPageTexts.map((pageText) =>
      encodePageTextWithShared(pageText, chrome.sharedText),
    );
    if (encoded.some((entry) => Array.isArray(entry))) {
      text = { shared: chrome.sharedText, pages: encoded };
    } else {
      text = sharePageText(batchPageTexts);
    }
  } else {
    text = sharePageText(batchPageTexts);
  }

  let links: {
    shared: Array<{ label: string; url: string }>;
    own: Array<Array<{ label: string; url: string }>>;
  };
  if (chrome?.sharedLinks.length) {
    const pinned = splitLinksWithShared(batchLinks, chrome.sharedLinks);
    if (pinned) {
      links = pinned;
    } else {
      // Keep the source's pinned link prefix intact so a single outlier or
      // redirected page does not invalidate subsequent normal batches.
      const refined = intersectSharedLinks(batchLinks, chrome.sharedLinks);
      if (refined.length > 0) {
        links = splitLinksWithShared(batchLinks, refined)!;
      } else {
        links = splitLinksOnEveryPage(batchLinks);
      }
    }
  } else {
    links = splitLinksOnEveryPage(batchLinks);
  }

  // Source-level pinned shared text and links precede the listings so every
  // batch from the same source (including 1-page tail batches) reuses both
  // from the provider's prompt cache byte-identically.
  const sharedTextObj = text.shared.length
    ? { textOnEveryPage: text.shared }
    : undefined;
  const sharedLinksObj = links.shared.length
    ? { linksOnEveryPage: links.shared }
    : undefined;
  const lead = sharedTextObj
    ? JSON.stringify(sharedTextObj).slice(0, -1)
    : sharedLinksObj
      ? JSON.stringify(sharedLinksObj).slice(0, -1)
      : undefined;
  const leadEnd =
    sharedTextObj && sharedLinksObj
      ? `,${JSON.stringify(sharedLinksObj).slice(1, -1)}`
      : undefined;
  const data = {
    ...(sharedTextObj ?? {}),
    ...(sharedLinksObj ?? {}),
    ...(input.continueInBrowser ? { snapshotSource: "browser" as const } : {}),
    listings: batch.map(({ read, description }, id) => ({
      id,
      title: read.card.title,
      url: read.card.url,
      finalUrl: read.page.finalUrl,
      resolvedLandingUrl: read.page.finalUrl,
      ...(read.page.finalUrl && read.page.finalUrl !== read.card.url
        ? { redirectedFromRequestedUrl: true }
        : {}),
      card: read.card.text,
      ...(read.card.locationHint
        ? { cardLocation: read.card.locationHint }
        : {}),
      pageText: text.pages[id],
      ...(read.body.inlineImages
        ? { inlineImages: read.body.inlineImages }
        : {}),
      ...(read.descriptions.length
        ? { metaDescriptions: read.descriptions }
        : {}),
      links: links.own[id],
      ...(description !== undefined ? { description } : {}),
      published: read.structured
        ? {
            title: read.structured.title,
            company: read.structured.company,
            location: read.structured.location,
            ...read.structured.publishedWorkFacts,
            workModeHints: read.structured.workModeHints,
            employmentType: read.structured.employmentType,
            jsonLdSalaryText: read.structured.salaryText,
            postedAt: read.structured.postedAt,
            postedAtText: read.structured.postedAtText,
            validThrough: read.structured.validThrough,
            directApplyUrl: read.structured.directApplyUrl,
            descriptionLikelyTruncated:
              read.structured.descriptionLikelyTruncated,
          }
        : null,
    })),
  };
  return { data, lead, leadEnd };
}

/** Asks the model what each page of the batch says and sorts the answers. */
async function readMetadata(
  input: ReadListingsInput,
  chromeMap: SourceChromeMap,
  batch: PreparedRead[],
  part: ReadListingResult & {
    indexes: NonNullable<ReadListingResult["indexes"]>;
  },
): Promise<void> {
  const { failures, indexes } = part;
  const { data, lead, leadEnd } = pageReadInput(input, chromeMap, batch);
  const answer = await ask(input, {
    instruction: PAGE_READ_BASE_INSTRUCTION,
    data,
    schema: z.object({ jobs: z.array(z.unknown()) }),

    reasoningTask: "page_read",

    leadText: lead,
    leadEnd,
  });
  const rows = answer.jobs.map((job) => fieldsSchema.safeParse(job));
  for (const [id, { read }] of batch.entries()) {
    const matching = rows.filter((row) => row.success && row.data.id === id);
    const row = matching[0];
    const fields = matching.length === 1 && row?.success ? row.data : null;
    if (!fields) {
      failures.push({
        url: read.card.url,
        reason:
          "Metadata response did not return this listing exactly once with valid fields.",
        ...(input.lane !== "browser" ? { requiresBrowser: true } : {}),
      });
      continue;
    }
    if (fields.index === true) {
      indexes.push({
        requestedUrl: read.card.url,
        indexUrl: read.page.finalUrl,
      });
      continue;
    }
    if (
      input.continueInBrowser &&
      !fields.closed &&
      !read.card.closed &&
      (fields.requiresInteraction ?? !fields.fullListingRead)
    ) {
      failures.push({
        url: read.card.url,
        reason:
          "The rendered page needs browser interaction to read the complete vacancy.",
        requiresBrowser: true,
      });
      continue;
    }
    if (fields.isListing === false) {
      failures.push({
        url: read.card.url,
        reason:
          "The reader did not identify the requested vacancy on the page it received.",
        ...(input.lane !== "browser" ? { requiresBrowser: true } : {}),
      });
      continue;
    }
    if (
      fields.matchesRequestedListing === false &&
      !fields.closed &&
      !read.card.closed
    ) {
      failures.push({
        url: read.card.url,
        reason:
          "The landed page showed a different vacancy than the one requested.",
        ...(input.lane !== "browser" ? { requiresBrowser: true } : {}),
      });
      continue;
    }
    if (
      !fields.fullListingRead &&
      !fields.closed &&
      !read.card.closed &&
      (input.lane !== "browser" || input.continueInBrowser)
    ) {
      failures.push({
        url: read.card.url,
        reason:
          "The reader did not find the vacancy's complete published text on this page.",
        ...(input.lane !== "browser" ? { requiresBrowser: true } : {}),
      });
      continue;
    }
    const job = toFoundJob(input, read, {
      title: fields.title || read.card.title || "Title not stated",
      company: fields.company || "Company not stated",
      location: fields.location,
      workModes: fields.workModes,
      sourceJobId: fields.sourceJobId,
      employmentType: fields.employmentType,
      seniority: fields.seniority,
      salaryText: fields.salaryText,
      ...(fields.canonicalUrl ? { canonicalUrl: fields.canonicalUrl } : {}),
      ...(fields.applyUrl !== undefined ? { applyUrl: fields.applyUrl } : {}),
      closed: Boolean(read.card.closed || fields.closed),
      ...(fields.matchesRequestedListing !== undefined
        ? { matchesRequestedListing: fields.matchesRequestedListing }
        : {}),
      fullListingRead: fields.fullListingRead,
      postedAt: fields.postedAt,
      postedAtText: fields.postedAtText,
      cardPostedAtText: fields.cardPostedAtText,
      hiringPlaceEvidence: fields.hiringPlaceEvidence,
      travelEvidence: fields.travelEvidence,
      timeZoneEvidence: fields.timeZoneEvidence,
      descriptionSupplement: fields.descriptionSupplement,
    });
    if (job) part.jobs.push(job);
  }
}

/** Reads one batch. Other batches and their jobs survive its failure. */
export async function readBatch(
  input: ReadListingsInput,
  chromeMap: SourceChromeMap,
  batch: PreparedRead[],
) {
  const part = {
    jobs: [] as FoundJob[],
    failures: [] as ReadListingResult["failures"],
    indexes: [] as NonNullable<ReadListingResult["indexes"]>,
  };
  try {
    await readMetadata(input, chromeMap, batch, part);
  } catch (error) {
    input.signal?.throwIfAborted();
    // Other batches and their completed jobs survive this response failure.
    const completed = new Set(
      part.jobs.flatMap((job) =>
        [
          job.url,
          ...(job.listingCardEvidence ? [job.listingCardEvidence.url] : []),
          ...(job.alternateUrls ?? []),
        ].map((url) => `${job.sourceId}\n${url}`),
      ),
    );
    for (const { read } of batch)
      if (!completed.has(`${read.card.sourceId}\n${read.card.url}`))
        part.failures.push({
          url: read.card.url,
          reason: error instanceof Error ? error.message : String(error),
          ...(input.lane !== "browser" ? { requiresBrowser: true } : {}),
        });
  }
  await input.onRead?.(
    batch.map(({ read }) => read.card),
    {
      jobs: part.jobs,
      failures: part.failures,
      ...(part.indexes.length ? { indexes: part.indexes } : {}),
    },
  );
  return part;
}

const PAGE_READ_BASE_INSTRUCTION = `Read listing metadata faithfully from the page text and published facts. inlineImages describes images inside the listing whose pixels are missing here. When the page offers a heading and application instructions but the vacancy itself appears to be in a poster, mark fullListingRead=false and, when available, requiresInteraction=true so the browser can inspect the image. Ordinary logos or decorative images do not make a full text description incomplete. Each listing carries its requested url, resolvedLandingUrl (finalUrl), redirectedFromRequestedUrl when a redirect occurred, and complete page text; its description is the body extracted from that page, sent only when it holds text the page text lacks, and a block the page repeated verbatim appears once. A pageText array holds ordered pieces of that page: join its string pieces and the exact textOnEveryPage blocks selected by its zero-based numeric references, without inserting separators (ignore any textOnEveryPage block a listing does not reference). A string pageText is already complete. linksOnEveryPage, when present, are the links found on every page in this request, such as site navigation; each listing's links are its other links. Never use another listing as its evidence. A posting can have navigation, other vacancies and sign-in prompts alongside its own duties. Read the requested posting's text and published fields together. metaDescriptions are descriptions published in the page head. They may contain the full vacancy on a client-rendered site, a teaser or general site copy. When the body is empty they supply the saved text. Otherwise include any additional vacancy text from them in descriptionSupplement. Decide whether each page is a vacancy: set isListing=false for a sign-in page, error page, blog/editorial article, talent pool or results list. Set index=true only for a distinct sub-index the card represents, such as an employer’s multi-role page or a category directory. Its vacancies are collected under their own URLs. If the requested vacancy is missing or expired and the site redirects to its main jobs index or search home, return the requested vacancy with its original canonicalUrl, isListing=true, closed=true and index=false. The landing URL may carry a query or fragment for the missing-posting notice. Use this same closed outcome when the site redirects to an error/not-found page or the page explicitly says the vacancy is closed. Also use this same closed outcome with fullListingRead=false, matchesRequestedListing=false and applyUrl=null when the requested URL redirects to or serves a different vacancy (a different employer or clearly different role than the requested card), whether that other vacancy is open or closed. Set matchesRequestedListing=false whenever the landed page does not show the requested vacancy (including redirects to a main jobs index, search home, error/not-found page, or another employer's posting), and matchesRequestedListing=true when the landed page is the requested vacancy itself. Use the card to identify it and do not copy facts from other postings. An old posting date alone does not show the vacancy is closed. Missing title or employer alone does not make a vacancy unreadable. Use empty strings for unknown metadata; the complete text remains available for fit. Return {"jobs":[{"id":0,"title":"...","company":"actual hiring employer, never the board or ATS brand","location":"...","workModes":["remote"|"hybrid"|"onsite"|"flexible"],"sourceJobId":"this site's own ID for the posting, from the page or its URL"|null,"employmentType":string|null,"seniority":string|null,"salaryText":string|null,"canonicalUrl":"real listing URL","applyUrl":string|null,"closed":boolean,"isListing":boolean,"index":boolean,"matchesRequestedListing":boolean,"fullListingRead":boolean,"postedAt":string|null,"postedAtText":string|null,"cardPostedAtText":string|null,"hiringPlaceEvidence":string|null,"travelEvidence":string|null,"timeZoneEvidence":string|null,"descriptionSupplement":string|null}]}. For salaryText, read pay from the visible posting (pageText or description) and preserve its exact currency symbol or ISO code (such as €, EUR, £, GBP, CHF, $, USD), figures, and interval verbatim; never convert currencies, assume $/USD, or let published.jsonLdSalaryText override a visible posting's currency or pay range (structured JSON-LD metadata often defaults currency to USD even on non-USD postings). Use published.jsonLdSalaryText only when the visible posting states no pay figures at all. Set fullListingRead=true only if the page shows the vacancy’s complete published text. Use false for preview or card text, a description with sections missing, or a page that still needs to render or be opened on the employer’s site. Use the card to identify the vacancy. The card cannot supply proof of its full text. A partial vacancy will be passed to the browser reader. One result per id. Unknown fields are null or empty strings/arrays. Preserve employer and requisition numbers exactly. For this vacancy’s own publication, copy the exact detail-page label into postedAtText and the card label into cardPostedAtText, including relative ages and qualifiers. Keep their sources separate. Give postedAt only for an explicit publication date (YYYY-MM-DD or ISO timestamp with offset). Leave it null for a relative age. Never calculate a date from an age or use an update, first sighting, start date, expiry, deadline or another vacancy’s date. Inspect resolvedLandingUrl (finalUrl) and candidate links carefully: keep the real listing URL through redirects, and never record a generic login/account portal, error/unavailable page, blog/news/editorial article, homepage, navigation link, or help article as applyUrl (return applyUrl=null whenever no real job-application URL was observed). When a login or redirect link carries its listing destination, return that actual canonicalUrl. Choose applyUrl only from the supplied own-listing links or published direct-apply fact that genuinely lead to the application entry for this vacancy. The saved description already includes the main vacancy body. Even when fullListingRead=true, inspect the visible header, badges, sidebar and adjoining sections as well as the whole body. Copy exact labels and wording for hiring places, travel, time zones and required overlap into separate fields. Use hiringPlaceEvidence for explicit hiring regions, applicant residence or work locations, exclusions and office attendance, travelEvidence for travel or visits, and timeZoneEvidence for hiring time zones, hours and required overlap. Include all alternatives and qualifiers such as "only" even beside a generic remote label. Use null for absent evidence. Include explicit card restrictions even when the page only says remote. Keep card and detail quotes attributed separately, including conflicts. When summarizing location, include explicit residence restrictions in the body even if the board header uses a broader region. Preserve contradictory wording in hiringPlaceEvidence. A location summary or workModes cannot replace these quotes. Distinguish published.jobLocation (workplace), applicantLocationRequirements (applicant geography) and jobLocationType (work mode). Do not infer an applicant restriction from an office or a time zone. Use descriptionSupplement for other exact vacancy text outside the extracted body, including sponsorship, pay and application instructions, or null when absent. Leave out navigation, cookie notices, filler, and other vacancies. Do not assess fit or summarize the body. When snapshotSource is "browser", these snapshots are from a live browser after loading the page: also include "requiresInteraction":boolean on each returned job object — set requiresInteraction=true if an unfinished read can continue through a page control, a sign-in, a verification step, a link to the employer's posting, or waiting for a still-loading page (a loading shell, error or access screen can obscure the requested vacancy; use the browser to continue an unresolved read), and set requiresInteraction=false for a complete vacancy, an unrelated page or a definitively unavailable page (an Apply button that requires signing in does not keep the vacancy description from being complete).`;
