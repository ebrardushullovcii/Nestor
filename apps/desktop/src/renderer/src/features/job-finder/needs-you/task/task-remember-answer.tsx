import type {
  NeedsYouDetails,
  NeedsYouTask,
  WorkbenchDraft,
} from "@nestor/contracts";
import {
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
} from "@nestor/contracts";
import { Checkbox } from "@renderer/components/ui/checkbox";
import type { Dispatch, SetStateAction } from "react";
import {
  eligibilityScopeLine,
  EMPLOYER_ANSWER_SCOPE,
  plural,
} from "../../shared/triage-format";
import { draftDestination } from "./task-answer-copy";

export function TaskRememberAnswer({
  task,
  draft,
  details,
  perApplication,
  rememberHint,
  edit,
  busy,
  reuseScope,
  country,
  allSitesCountry,
  setAllSitesCountry,
}: {
  task: NeedsYouTask;
  draft: WorkbenchDraft;
  details: NeedsYouDetails;
  perApplication: boolean;
  rememberHint: string;
  edit: (value: Partial<WorkbenchDraft>) => void;
  busy: boolean;
  reuseScope: string;
  country: string | null;
  allSitesCountry: string | null;
  setAllSitesCountry: Dispatch<SetStateAction<string | null>>;
}) {
  return task.input !== "file" && draft.workbench && draft.answer.trim() ? (
    <p className="text-xs text-foreground-muted">
      {draftDestination(draft, details)} Change who gets this answer in
      Workbench.
    </p>
  ) : perApplication ? (
    <p className="text-xs text-foreground-muted">
      {isEligibilityConflictConfirmKey(task.key)
        ? eligibilityScopeLine(task)
        : task.answerScope === "employer" &&
            task.input !== "file" &&
            !isStepHandoverPrompt(task.prompt)
          ? EMPLOYER_ANSWER_SCOPE
          : "This is for this application only. Nothing is saved for other forms."}
    </p>
  ) : (
    <>
      {details.draft?.answer ? (
        <p className="text-sm text-foreground-soft">
          Review this draft answer before saving. You can change it here.
        </p>
      ) : null}
      <label className="flex items-start gap-2.5 text-sm">
        <Checkbox
          // Named by the short line; the longer one describes it.
          aria-describedby={rememberHint}
          checked={draft.remember}
          className="translate-y-0.5"
          onCheckedChange={(value) => edit({ remember: value === true })}
          disabled={busy}
        />
        <span className="grid gap-0.5">
          <span className="font-medium text-foreground">
            Remember for matching questions
          </span>
          <span
            aria-hidden="true"
            className="text-xs text-foreground-muted"
            id={rememberHint}
          >
            Saves for {reuseScope}. Matching open questions can be answered now,
            even if their options differ.
          </span>
        </span>
      </label>
      {draft.remember && country && task.scope.siteOrigin ? (
        <label className="grid gap-1 text-sm">
          Where to reuse this answer
          <select
            className="h-10 rounded-(--radius-field) border border-(--field-border) bg-(--field) px-2"
            disabled={busy}
            value={allSitesCountry === country ? "global" : "site"}
            onChange={(event) =>
              setAllSitesCountry(
                event.target.value === "global" ? country : null,
              )
            }
          >
            <option value="site">This site only · {country}</option>
            <option value="global">Every site · {country}</option>
          </select>
        </label>
      ) : null}
      <p className="text-xs text-foreground-muted">
        {draft.remember
          ? `For ${plural(details.applications.length, "listed role", "listed roles")} and matching questions.`
          : `Only for ${plural(details.applications.length, "listed role", "listed roles")}. Nothing is saved for reuse.`}
      </p>
    </>
  );
}
