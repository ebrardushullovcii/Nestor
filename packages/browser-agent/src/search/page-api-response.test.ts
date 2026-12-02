import { expect, test } from "vitest";
import { findPostingCollections, readJsonPointer } from "./page-api-response";

test("finds nested arrays and keyed posting records at escaped JSON Pointers", () => {
  const keyed = {
    first: { job_title: "Engineer", application_url: "/a" },
    second: { title: "Designer", description: "Design products" },
    other: { title: "Navigation heading" },
  };
  const graph = [
    { "@type": "BreadcrumbList", name: "Careers" },
    { "@type": ["Thing", "https://schema.org/JobPosting"] },
    { "@type": "JobPosting" },
  ];
  const payload = { "data/~feeds": [null, { keyed, "@graph": graph }] };
  const collections = findPostingCollections(payload);
  expect(collections).toEqual([
    { pointer: "/data~1~0feeds/1/keyed", recordCount: 2 },
    { pointer: "/data~1~0feeds/1/@graph", recordCount: 2 },
  ]);
  expect(readJsonPointer(payload, collections[0].pointer)).toBe(keyed);
  expect(readJsonPointer(payload, collections[1].pointer)).toBe(graph);
  expect(
    findPostingCollections([
      { title: "Heading", url: " " },
      { name: "Menu", href: "/home" },
    ]),
  ).toEqual([]);
});
