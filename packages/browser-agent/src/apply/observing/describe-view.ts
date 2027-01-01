import {
  shouldRefreshDeltaChain,
  recordFullView,
  recordDeltaView,
} from "../conversation/view-history";
import type { ApplyRun } from "../run/apply-run";
import {
  provenanceKeyFor,
  countProvenanceKeys,
  computeControlProvenance,
} from "../form-state/control-provenance";
import { isTrackedEmployerAuxTab, tabScreenKey } from "../tabs/helper-tabs";
import { describeBrowserError } from "@nestor/contracts";
import { unresolvedSendsFact, actionLineageFact } from "../sends/send-facts";
import { readPage } from "./observe";
import { applyObservationView, auxiliaryTab } from "../../page/page-view";
import { formatApplyObservationView } from "../../page/page-changes";
import type { ApplyFormObservation } from "../../page/page-types";

export function describeView(
  run: ApplyRun,
  page: ApplyFormObservation,
  full = false,
): string {
  run.modelActivity.throwIfAborted();
  const controlProvenance = computeControlProvenance(run, page);
  const activeAux = auxiliaryTab(page);
  const skipWriteChanges = Boolean(
    activeAux && !isTrackedEmployerAuxTab(run, page, activeAux.id),
  );
  const view = applyObservationView(page, {
    controlProvenance,
    ...(skipWriteChanges
      ? {}
      : {
          writeChanges: run.fieldWrites.noteChanges(
            page,
            tabScreenKey(page),
            (control) => provenanceKeyFor(run, page, control),
            countProvenanceKeys(run, page),
          ),
        }),
  });
  const previous = run.lastView;
  const needsFullRefresh =
    full ||
    !previous ||
    view.pageKey !== previous.pageKey ||
    (run.appendOnlyHistory && shouldRefreshDeltaChain(run.views));
  run.lastView = view;
  if (!run.appendOnlyHistory || needsFullRefresh) {
    return recordFullView(
      run.views,
      formatApplyObservationView(view),
      page,
      view,
    );
  }
  return recordDeltaView(
    run.views,
    formatApplyObservationView(view, previous),
    page,
    view,
  );
}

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
