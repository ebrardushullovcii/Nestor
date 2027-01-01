import {
  applyObservationView,
  formatApplyObservationView,
} from "../apply-prompts";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import {
  provenanceKeyFor,
  countProvenanceKeys,
  computeControlProvenance,
} from "../form-state/control-provenance";
import {
  auxiliaryTab,
  isTrackedEmployerAuxTab,
  tabScreenKey,
} from "../tabs/helper-tabs";

export function describeView(
  run: ApplyRun,
  page: ApplyFormObservation,
  full = false,
): string {
  run.modelActivity.throwIfAborted();
  const controlProvenance = computeControlProvenance(run, page);
  const activeAux = auxiliaryTab(run, page);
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
            tabScreenKey(run, page),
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
    (run.appendOnlyHistory && run.views.shouldRefreshDeltaChain());
  run.lastView = view;
  if (!run.appendOnlyHistory || needsFullRefresh) {
    return run.views.recordFullView(
      formatApplyObservationView(view),
      page,
      view,
    );
  }
  return run.views.recordDeltaView(
    formatApplyObservationView(view, previous),
    page,
    view,
  );
}
