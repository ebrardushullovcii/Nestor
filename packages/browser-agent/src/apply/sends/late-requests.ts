import { traceEvent, traceSafe } from "@nestor/core/run-trace";
import { describeBrowserError } from "@nestor/contracts";
import type { SendMutationWatch } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { saveAfterPress } from "./after-press";

export async function saveLateSendRequests(
  run: ApplyRun,
  sendCallId: string,
  watch: SendMutationWatch,
) {
  const requests = await watch.flush(run.signal);
  if (!requests.length) return;
  // These belong to the original press, but have no contemporaneous page read.
  const facts = saveAfterPress(
    run,
    sendCallId,
    "submit_application",
    requests,
    null,
  );
  const outcome = run.sendDecisions.get(sendCallId);
  if (facts?.requests.length && outcome !== "submitted" && outcome !== "failed")
    run.lateSendRequests.set(sendCallId, [
      ...(run.lateSendRequests.get(sendCallId) ?? []),
      ...facts.requests,
    ]);
}

export async function saveLateSendRequestsSafely(
  run: ApplyRun,
  sendCallId: string,
  watch: SendMutationWatch,
) {
  try {
    await saveLateSendRequests(run, sendCallId, watch);
  } catch (error) {
    traceEvent("apply_late_send_observation_failed", {
      sendCallId,
      error: traceSafe(
        describeBrowserError(error, "Saving late send observation failed."),
      ),
    });
  }
}

export async function settleSendWatch(run: ApplyRun, sendCallId: string) {
  const watch = run.sendWatches.get(sendCallId);
  if (!watch) return;
  watch.stop();
  run.sendWatches.delete(sendCallId);
  await saveLateSendRequestsSafely(run, sendCallId, watch);
}

export function watchSend(run: ApplyRun, sendCallId: string, origin: string) {
  if (run.sendWatches.has(sendCallId) || !run.config.hands.watchFormMutations)
    return;
  const watch: SendMutationWatch = {
    origin,
    ...run.config.hands.watchFormMutations(
      origin,
      () =>
        [...run.sendWatches.values()]
          .reverse()
          .find((entry) => entry.origin === origin) === watch,
      () => run.activeFieldAction,
    ),
  };
  run.sendWatches.set(sendCallId, watch);
}

export function takeLateSendRequests(run: ApplyRun): string[] {
  const facts = [...run.lateSendRequests].map(
    ([id, requests]) =>
      `Form-origin responses observed after the press window for sendCallId=${id}: ${JSON.stringify(requests)}`,
  );
  run.lateSendRequests.clear();
  return facts;
}
