import { describeBrowserError } from "@nestor/contracts";
import type { ApplyRun } from "../run/apply-run";
import { unresolvedSendsFact, actionLineageFact } from "../sends/send-facts";
import { describeView } from "./describe-view";
import { readPage } from "./read-page";

/** The first look at the page, as the model reads it before its first step. */
export async function readOpeningPage(run: ApplyRun) {
  let opening: string;
  let initialOrigin: string | null = null;
  try {
    const initialPage = await readPage(run);
    initialOrigin = initialPage.origin;
    opening = [
      describeView(run, initialPage, true),
      unresolvedSendsFact(run),
      actionLineageFact(run),
    ]
      .filter(Boolean)
      .join("\n\n");
  } catch (error) {
    opening = `The initial read failed: ${describeBrowserError(error, "The browser failed.")}. Recover with observe, wait or navigate.`;
  }
  return { opening, initialOrigin };
}
