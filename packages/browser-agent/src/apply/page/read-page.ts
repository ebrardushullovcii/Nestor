import type { ApplyRun } from "../run/apply-run";
import { observe } from "./observe";
import { saveProgress } from "./save-progress";

export async function readPage(run: ApplyRun, afterSend?: string) {
  const next = await run.config.hands.observe();
  observe(run, next, afterSend);
  saveProgress(run, next);
  return next;
}
