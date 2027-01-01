import {
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
} from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { openPreparedApplication } from "../../../application-detail/actions/open-application";
import { plainText } from "../../../shared/notices/handoff-text";
import { stillNeedsLines } from "../../../shared/triage-format";
import { savesOnClick } from "../fields/instant-answer";
import { describeError } from "../../task/task-answer-copy";
import { askingEmployerRoles } from "../../workbench/cards/triage-card-exits";
import { useRolePicker } from "./use-role-picker";
import { useWorkbenchDraft } from "../../workbench/cards/use-workbench-draft";
import type { WriteCardProps } from "./write-card-props";

export function useWriteCardDraft({
  props,
}: {
  props: Pick<WriteCardProps, "item" | "busy" | "onAnswer">;
}) {
  const { task } = props.item;
  const confirmation = isEligibilityConflictConfirmKey(task.key);
  const conflict = confirmation
    ? task.askReason?.eligibilityConflict
    : undefined;
  const onlyRole =
    confirmation && props.item.applications.length === 1
      ? props.item.applications[0]
      : undefined;
  const navigate = useNavigate();
  const { showToast } = useToast();
  const draft = useWorkbenchDraft(task.id, props.item.draft);
  const { value } = draft;
  const pagePress = isStepHandoverPrompt(task.prompt);
  const upload = task.input === "file";
  const onPage = pagePress || upload;
  const instant = !onPage && savesOnClick(task);
  // As on an answer card: a filled-in earlier answer waits for Save.
  const [prefilled, setPrefilled] = useState(false);
  const [working, setWorking] = useState<"open" | "file" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileName =
    upload && value
      ? value.replace(/^Use /u, "").replace(/ \(saved file .*\)\.$/u, "")
      : null;
  const locked = props.busy || !!working || draft.saving;
  const roles = useRolePicker({
    roles: props.item.applications,
    busy: locked || !!fileName,
    scope: onPage
      ? "role"
      : task.answerScope === "employer"
        ? "employer"
        : "selection",
    restored: props.item.draft?.workbench?.applicationIds,
    onPick: (ids) => draft.change(value, false, ids, null),
    // Start with the waiting roles at the employer whose form asked.
    suggested: onPage
      ? undefined
      : askingEmployerRoles(props.item.applications),
  });
  const disabled = locked || !roles.ids.length;
  const applicationId = roles.ids[0];
  const save = (answer: string) => {
    if (disabled || !answer.trim()) return;
    void draft
      .commit((revision) => props.onAnswer(answer.trim(), roles.ids, revision))
      .then((saved) => {
        if (saved) {
          roles.clear();
        }
      });
  };
  const onSite = async (action: "open" | "file") => {
    if (!applicationId || disabled) return;
    setWorking(action);
    setError(null);
    try {
      if (action === "open") {
        if (!(await openPreparedApplication(applicationId, showToast)))
          throw new Error(
            "This page could not be opened. Try again or open Details.",
          );
        return;
      }
      const details = await window.nestor.needsYou.run("get_need", {
        id: task.id,
      });
      const application = details?.applications.find(
        (row) => row.id === applicationId,
      );
      if (!application)
        throw new Error("This role is no longer waiting for this file.");
      const result = await window.nestor.jobFinder.importCandidateAsset({
        kind: task.askReason?.selectedDocument?.kind ?? "other",
        consentScope: "job_application_attachment",
        forJob: {
          jobId: String(application.jobId),
          title: application.title,
          company: application.company,
        },
      });
      if (result.status !== "imported") return;
      const name = result.asset.originalName;
      const answer = `Use ${name} (saved file ${result.asset.id}).`;
      draft.change(answer, false, [applicationId], null);
      if (
        await draft.commit((revision) =>
          props.onAnswer(answer, [applicationId], revision),
        )
      ) {
        roles.clear();
      }
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setWorking(null);
    }
  };
  const prompt = plainText(task.prompt);
  const stillNeeds = stillNeedsLines(
    props.item.alsoWaiting,
    props.item.applications,
    roles.ids.length ? roles.ids : undefined,
  );
  return {
    applicationId,
    task,
    confirmation,
    conflict,
    onlyRole,
    navigate,
    draft,
    value,
    pagePress,
    upload,
    onPage,
    instant,
    prefilled,
    setPrefilled,
    working,
    error,
    fileName,
    roles,
    disabled,
    save,
    onSite,
    prompt,
    stillNeeds,
  };
}
