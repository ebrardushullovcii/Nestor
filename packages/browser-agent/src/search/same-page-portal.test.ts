import { expect, test } from "vitest";
import type { IndexPageLog } from "@nestor/contracts";
import { collectSource } from "./listing-engine";
import { readInventoryHtml } from "./listing-html";

// Live 2026-12-14: a careers page listed 77 postings as link cards with no
// heading and offered "View open positions" as a link to `#positions` on the
// same page. The HTTP reader followed that anchor back to the page it had
// just finished and reported the source done with 0 listings.
const url = "https://careers.example.test/careers";
const card = (n: number) =>
  `<a data-testid="careers/position/${n}" href="/careers/engineer-${n}-62307630${n}"><div><p data-testid="careers/position-title/${n}">Engineer ${n}</p><p>Remote</p></div><div>Read more</div></a>`;
const html = `<html><body><main><h1>Careers</h1><p>Build the web with us. We are hiring across engineering, sales and support teams worldwide.</p><a href="#positions">View open positions</a><section id="positions">${[1, 2, 3].map(card).join("")}</section></main></body></html>`;
const unreadableHtml = `<html><body><main><h1>Careers</h1><p>Build the web with us. We are hiring across engineering, sales and support teams worldwide.</p><a href="#positions">View open positions</a><section id="positions"><button type="button">Load roles</button></section></main><script src="/app.js"></script></body></html>`;

test("a link to a section of the same page is not another index and heading-less career cards are extracted", () => {
  const parsed = readInventoryHtml(html, url, { id: "s", label: "s" });
  expect(parsed.portals).toEqual([]);
  expect(parsed.cards.map((entry) => entry.title)).toEqual([
    "Engineer 1",
    "Engineer 2",
    "Engineer 3",
  ]);
  const spa = `<a href="#/jobs">View all jobs</a>`;
  expect(readInventoryHtml(spa, url, { id: "s", label: "s" }).portals).toEqual([
    `${url}#/jobs`,
  ]);
});

test("a careers page whose listings this reader cannot see is not reported complete and empty", async () => {
  const pages = new Map<string, string[]>();
  const pageLog: IndexPageLog = {
    urls: () => pages.keys(),
    links: (address) => pages.get(address) ?? null,
    record: (address, finalUrl, links) => {
      pages.set(address, [...links]);
      pages.set(finalUrl, [...links]);
    },
  };
  const reads: string[] = [];
  const inventory = await collectSource({
    source: { id: "s", label: "s", url },
    pageLog,
    indexPages: new Set<string>(),
    // A fetch reports the address without its anchor.
    readPage: (target: string) => {
      reads.push(target);
      return Promise.resolve({
        finalUrl: target.split("#")[0] ?? target,
        html: unreadableHtml,
      });
    },
  });
  expect(reads).toEqual([url]);
  expect(inventory.cards).toEqual([]);
  expect(inventory.complete).toBe(false);
  expect(inventory.notes.join(" ")).toContain(
    "browser navigation may be needed",
  );
});
