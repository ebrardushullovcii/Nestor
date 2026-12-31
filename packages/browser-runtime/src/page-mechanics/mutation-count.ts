import type { Page } from "playwright";

const mutationCounts = new WeakMap<Page, { count: number }>();

export function mutationCounter(page: Page): { count: number } {
  let counter = mutationCounts.get(page);
  if (!counter) {
    counter = { count: 0 };
    mutationCounts.set(page, counter);
    const current = counter;
    page.on("request", (request) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()))
        current.count += 1;
    });
  }
  return counter;
}
