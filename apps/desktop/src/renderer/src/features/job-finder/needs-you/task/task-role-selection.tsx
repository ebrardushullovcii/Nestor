import type {
  NeedsYouDetails,
  NeedsYouTask,
  WorkbenchDraft,
} from "@nestor/contracts";
import { isStepHandoverPrompt, isUploadRepairPrompt } from "@nestor/contracts";
import { TextLink } from "@renderer/components/ui/text-link";
import type { Dispatch, SetStateAction } from "react";
import { Link } from "react-router-dom";
import {
  applicationStepsRoute,
  itemDetailsRoute,
} from "../../shared/triage-format";

export function TaskRoleSelection({
  byRole,
  details,
  role,
  busy,
  draft,
  setRoleId,
  sharedQuestion,
  task,
  country,
  id,
}: {
  byRole: boolean;
  details: NeedsYouDetails;
  role: NeedsYouDetails["applications"][number] | undefined;
  busy: boolean;
  draft: WorkbenchDraft;
  setRoleId: Dispatch<SetStateAction<number | null>>;
  sharedQuestion: boolean;
  task: NeedsYouTask;
  country: string | null;
  id: number;
}) {
  return (
    <>
      {byRole && (details.applications.length > 1 || !role) ? (
        <label className="grid gap-2 text-sm">
          Role
          <select
            value={role?.id ?? ""}
            disabled={busy || (!!draft.answer.trim() && !!draft.workbench)}
            onChange={(event) => setRoleId(Number(event.target.value) || null)}
            className="h-10 min-w-0 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3"
          >
            <option value="">Choose an application</option>
            {details.applications.map((app) => (
              <option key={app.id} value={app.id}>
                {[app.company, app.title, app.location, "#" + app.id]
                  .filter(Boolean)
                  .join(" · ")}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {sharedQuestion &&
      role &&
      task.input !== "file" &&
      !isStepHandoverPrompt(task.prompt) &&
      !isUploadRepairPrompt(task.prompt) &&
      !draft.answer.trim() ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <TextLink asChild>
            <Link to={applicationStepsRoute(role.id)}>Choose more roles</Link>
          </TextLink>
          {country !== null && task.answerScope !== "employer" ? (
            <TextLink asChild>
              <Link to={itemDetailsRoute(id)}>
                Answer for all waiting roles
              </Link>
            </TextLink>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
