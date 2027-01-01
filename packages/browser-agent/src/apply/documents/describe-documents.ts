import { serializeApplicationData } from "../application-facts";
import { isCoverLetterControl } from "../cover-letter";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";

export function describeDocuments(run: ApplyRun) {
  return serializeApplicationData(
    run.documentCatalog.map(({ id, label, fileName, mimeType, kind }) => ({
      id,
      label,
      fileName,
      mimeType,
      kind,
    })),
  );
}

export function isApplicationLetterOrStatement(
  run: ApplyRun,
  control: ApplyFormObservation["controls"][number],
) {
  return isCoverLetterControl(control);
}
