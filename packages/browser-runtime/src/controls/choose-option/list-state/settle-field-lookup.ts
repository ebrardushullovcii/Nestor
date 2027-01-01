import { reportSelfLimitHit } from "@nestor/core";
import type { ApplyWriteResult } from "@nestor/contracts";
import type { Locator, Page } from "playwright";
import type { ListsBefore } from "../../listbox-relation";
import type { ControlRequests } from "../../control-requests";
import { IDLE_MS, POLL_MS, pause, lookupTiming } from "../timing";
import { readList } from "./read-list";
import { attribute } from "./picker-facts";
import { boundList } from "./open-list";

/**
 * After input, report what the field's lookup offered once its list settles.
 * A replacement document or a detached field ends observation of that field.
 */
export async function settleFieldLookup(
  page: Page,
  locator: Locator,
  requests: ControlRequests,
  before: ListsBefore,
  signal?: AbortSignal,
): Promise<ApplyWriteResult["optionList"]> {
  const scope = (await requests.bound) ?? page;
  let lastKey: string | null = null;
  let stableSince = Date.now();
  for (;;) {
    signal?.throwIfAborted();
    if (!(await requests.controlIsPresent())) return undefined;
    const list = await boundList(scope, locator, before).catch(() => null);
    const state = list ? await readList(list) : null;
    const expanded = await attribute(locator, "aria-expanded").catch(
      () => null,
    );
    const busy =
      (state?.loading ?? false) ||
      (await attribute(locator, "aria-busy").catch(() => null)) === "true";
    const key = JSON.stringify({ state, busy, expanded });
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    requests.checkPage();
    const { quiet, idleAfter } = lookupTiming(
      requests,
      stableSince,
      IDLE_MS,
      busy,
    );
    if ((!busy && quiet) || idleAfter !== null) {
      if (busy && idleAfter !== null)
        reportSelfLimitHit({
          limit: "field_lookup_idle",
          kind: "idle",
          value: idleAfter,
          where: "browser-runtime/settleFieldLookup",
        });
      const failure = requests.lookupFailure();
      if (!state && !failure) return undefined;
      const open = expanded === "false" ? false : (state?.visible ?? false);
      return {
        open,
        busy,
        options: open ? (state?.options ?? []) : [],
        complete: false,
      };
    }
    await pause(POLL_MS, signal);
  }
}
