import type { Page } from "playwright";

/** One row of the visible list, whether or not tick boxes are showing. */
export const listRow = (page: Page, text: string) =>
  page
    .locator("main [data-list-row-id]:visible")
    .filter({ hasText: text })
    .first();

/** Rows show tick boxes only in select mode, which the Select button opens. */
export async function openSelectMode(page: Page) {
  const select = page
    .getByRole("main")
    .getByRole("button", { name: "Select", exact: true });
  // A list that was just filtered shows neither until its rows are read.
  await select
    .or(page.locator("main [data-selection-bar]:visible"))
    .first()
    .waitFor();
  if (await select.isVisible()) await select.click();
}

/** Untick everything and hide the tick boxes again. */
export async function leaveSelectMode(page: Page) {
  const bar = page.locator("main [data-selection-bar]:visible");
  const clear = bar.getByRole("checkbox", {
    name: "Clear the selection",
    exact: true,
  });
  if (await clear.isVisible()) await clear.click();
  const done = bar.getByRole("button", { name: "Done", exact: true });
  if (await done.isVisible()) await done.click();
}

/** Saved answers live in Profile; this list opens only from a link to it. */
export async function openNeedsList(
  page: Page,
  tab: "tasks" | "saved" = "saved",
) {
  const needs = encodeURIComponent(JSON.stringify({ tab }));
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/job-finder/actions?view=list&needs=${needs}`);
  await page
    .getByRole("group", { name: "Needs you view", exact: true })
    .getByRole("button", {
      name: tab === "saved" ? /^Saved answers \d/u : /^All items \d/u,
    })
    .and(page.locator("[aria-pressed='true']"))
    .waitFor();
  await leaveSelectMode(page);
}
