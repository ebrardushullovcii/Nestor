import type { ListingCard } from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { readListings, screenCards } from "./listing-engine";

function makeCard(index: number): ListingCard {
  return {
    title: `Backend Engineer ${index}`,
    url: `https://board.example/jobs/${index}`,
    text: `Backend Engineer ${index}\nAcme Corp\nRemote`,
    cardFingerprint: `fp-${index}`,
    sourceId: "board",
    sourceLabel: "Board",
  };
}

function makeStructuredJobHtml(index: number): string {
  const padding = "x".repeat(4096);
  return `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify(
    {
      "@context": "https://schema.org",
      "@type": "JobPosting",
      title: `Backend Engineer ${index}`,
      hiringOrganization: { "@type": "Organization", name: "Acme Corp" },
      jobLocationType: "TELECOMMUTE",
      datePosted: "2026-10-20",
      description: `Build distributed services for role ${index}.`,
    },
  )}</script></head><body><main><h1>Backend Engineer ${index}</h1><p>Build distributed services for role ${index}.</p><!-- ${padding} --></main></body></html>`;
}

test("streamed full-duty reads keep the same vacancy facts without holding the raw page", async () => {
  const card = makeCard(71);
  const finalUrl = "https://board.example/roles/71";
  const page = {
    html: makeStructuredJobHtml(71).replace(
      "</main>",
      '<a href="/apply/71">Apply here</a></main>',
    ),
    finalUrl,
    visibleText: "Backend Engineer 71\nEuropean hours.\nApply here",
  };
  const readPage = vi.fn(() => Promise.resolve(page));
  const run = async (stream: boolean) => {
    const related: ListingCard[] = [];
    const detailInputs: string[] = [];
    const client: LLMClient = {
      chatWithTools: (messages) => {
        const payload = String(messages[1].content);
        const data = JSON.parse(payload) as { titles?: unknown[][] };
        if (data.titles)
          return Promise.resolve({
            content: JSON.stringify({
              keep: { 0: data.titles[0]?.[3] === null ? 2 : 1 },
            }),
          });
        detailInputs.push(payload);
        return Promise.resolve({
          content: JSON.stringify({
            jobs: [{
              id: 0, title: card.title, company: "Acme Corp",
              location: "Remote", workModes: ["remote"], fullListingRead: true,
              closed: false, employmentType: null, sourceJobId: null,
              seniority: null, salaryText: null, applyUrl: null,
            }],
          }),
        });
      },
    };
    const screened = await screenCards({
      cards: [card],
      goals: { targetRoles: ["Engineer"], relatedRoles: [], strategy: "wide_net" },
      client,
      readPage,
      ...(stream ? {
        onRelated: (cards: ListingCard[]) => {
          related.push(...cards);
          return Promise.resolve();
        },
      } : {}),
    });
    const cards = stream ? related : screened.related;
    expect(cards).toHaveLength(1);
    if (stream) {
      expect(cards[0]?.listingPage).toBeUndefined();
      expect(JSON.stringify(cards)).not.toContain("application/ld+json");
    } else {
      expect(cards[0]?.listingPage).toEqual(page);
    }
    const read = await readListings({ cards, client, readPage });
    expect(read.failures).toEqual([]);
    expect(read.jobs).toHaveLength(1);
    const job = read.jobs[0];
    if (!job) throw new Error("Expected the job read from the original page");
    return { detailInputs, url: job.url, aliases: job.alternateUrls, description: job.description };
  };
  const control = await run(false);
  expect(await run(true)).toEqual(control);
  expect(readPage).toHaveBeenCalledTimes(2);
});

test("readListings streams large card waves in bounded windows instead of fetching all pages up front", async () => {
  const cards = Array.from({ length: 60 }, (_, index) => makeCard(index + 1));
  const events: string[] = [];
  let fetchedBeforeFirstOnRead = 0;
  let sawFirstOnRead = false;

  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      const { listings } = JSON.parse(String(messages[1].content)) as {
        listings: { id: number; title: string }[];
      };
      return Promise.resolve({
        content: JSON.stringify({
          jobs: listings.map(({ id, title }) => ({
            id,
            title,
            company: "Acme Corp",
            location: "Remote",
            workModes: ["remote"],
            fullListingRead: true,
            closed: false,
            sourceJobId: null,
            employmentType: null,
            seniority: null,
            salaryText: null,
            applyUrl: null,
          })),
        }),
      });
    }),
  };

  const result = await readListings({
    client,
    lane: "http",
    cards,
    readPage: (url) => {
      const id = Number(url.split("/").at(-1));
      events.push(`fetch:${id}`);
      if (!sawFirstOnRead) fetchedBeforeFirstOnRead += 1;
      return Promise.resolve({
        html: makeStructuredJobHtml(id),
        finalUrl: url,
      });
    },
    onRead: (readCards, partial) => {
      if (!sawFirstOnRead) sawFirstOnRead = true;
      events.push(`onRead:${readCards.length}:${partial.jobs.length}`);
      return Promise.resolve();
    },
  });

  expect(result.failures).toEqual([]);
  expect(result.jobs).toHaveLength(60);
  expect(new Set(result.jobs.map((job) => job.url)).size).toBe(60);
  // First window (48 cards) must stream through onRead before the trailing 12 cards are fetched.
  expect(sawFirstOnRead).toBe(true);
  expect(fetchedBeforeFirstOnRead).toBeLessThanOrEqual(48);
  const firstOnReadIndex = events.findIndex((entry) =>
    entry.startsWith("onRead:"),
  );
  const lastCardFetchIndex = events.indexOf("fetch:60");
  expect(firstOnReadIndex).toBeGreaterThan(-1);
  expect(lastCardFetchIndex).toBeGreaterThan(firstOnReadIndex);
});
