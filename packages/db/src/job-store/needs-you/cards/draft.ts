import { WorkbenchDraftSchema } from "@nestor/contracts";

export function readNeedsYouDraft(row: Record<string, unknown>) {
  return WorkbenchDraftSchema.parse({
    answer: row.answer,
    remember: row.remember === 1,
    revision: row.revision,
    ...(typeof row.workbench_json === "string"
      ? { workbench: JSON.parse(row.workbench_json) as unknown }
      : {}),
  });
}
