import type {
  NeedsYouAnswerGroup,
  NeedsYouAnswerScope,
  ProfileAnswerTarget,
} from "@nestor/contracts";
import {
  PROFILE_ANSWER_TARGETS,
  profileTargetFitsInput,
  reusableAnswerCountry,
} from "@nestor/contracts";
import { useMemo, useState } from "react";
import { plainText } from "../../../shared/notices/handoff-text";
import { companiesLine, stillNeedsLines } from "../../../shared/triage-format";
import type { AnswerCardProps } from "./answer-card-props";
import { savesOnClick } from "./instant-answer";
import { useRolePicker } from "../role-answers/use-role-picker";
import { useWorkbenchDraft } from "../../workbench/cards/use-workbench-draft";

export function useAnswerCardDraft({
  props,
}: {
  props: Pick<AnswerCardProps, "group" | "busy" | "onSave">;
}) {
  const { group } = props;
  const lead = group.lead;
  const draft = useWorkbenchDraft(lead.id, group.draft, group.taskIds);
  const { value } = draft;
  const busy = props.busy || draft.saving;
  const country = reusableAnswerCountry(lead);
  const [scope, setScope] = useState<NeedsYouAnswerScope>(
    initialAnswerScope(group),
  );
  const targets = useMemo(
    () =>
      (Object.keys(PROFILE_ANSWER_TARGETS) as ProfileAnswerTarget[]).filter(
        (target) => profileTargetFitsInput(target, lead.input),
      ),
    [lead.input],
  );
  // The one Profile field this answer can also fill: the field named by
  // the asking model (or chosen on an earlier draft). A field that cannot
  // hold this answer, or a dated eligibility answer, is never suggested.
  const fits = (candidate: ProfileAnswerTarget | null | undefined) =>
    candidate &&
    !lead.askReason?.eligibilityContext &&
    targets.includes(candidate)
      ? candidate
      : null;
  const priorTarget = fits(group.draft?.workbench?.profileTarget);
  const suggestedTarget = priorTarget ?? fits(group.profileTarget);
  const [target, setTarget] = useState<ProfileAnswerTarget | null>(() =>
    group.draft ? priorTarget : suggestedTarget,
  );
  const instant = savesOnClick(lead);
  // An earlier answer the person chose to fill in waits for their own Save,
  // even on a card whose choices otherwise save on click.
  const [prefilled, setPrefilled] = useState(false);
  const roles = useRolePicker({
    roles: group.applications,
    busy,
    scope: "selection",
    restored: group.draft?.workbench?.applicationIds,
    onPick: (ids) => draft.change(value, scope === "global", ids, target),
    suggested: group.suggestedApplicationIds,
  });
  // No model said this is the person's everywhere: the answer stays with
  // where it was asked, kept in the Profile for later forms to judge.
  const keptWithEmployer =
    !lead.answerScope && !lead.factKey && !lead.profileTarget;
  const disabled = busy || (scope === "employer" && !roles.ids.length);
  // A shared card can offer a true answer that none of the selected
  // forms accepts. Keep that fact available to Apply without presenting
  // the recheck as a completed field (or starting one on a chip click).
  const selectedFields =
    scope === "employer" && lead.input === "choice"
      ? group.versions?.filter((field) =>
          field.applicationIds.some((id) => roles.ids.includes(id)),
        )
      : undefined;
  const recheckOnly = (answer: string) =>
    !!answer &&
    !!selectedFields?.length &&
    selectedFields.every(
      ({ options }) => options.length && !options.includes(answer),
    );
  const recheck = recheckOnly(value);
  const save = (answer: string) => {
    if (disabled || !answer.trim()) return;
    void draft
      .commit((revision) =>
        props.onSave({
          answer: answer.trim(),
          scope,
          target,
          applicationIds: roles.ids,
          draftRevision: revision,
        }),
      )
      .then((saved) => {
        if (saved) {
          roles.clear();
        }
      });
  };
  const companyText = companiesLine(group.companies);
  const prompt = plainText(lead.prompt);
  const stillNeeds = stillNeedsLines(
    group.alsoWaiting,
    group.applications,
    scope === "employer" ? roles.ids : undefined,
  );
  return {
    group,
    lead,
    draft,
    value,
    busy,
    country,
    scope,
    setScope,
    suggestedTarget,
    target,
    setTarget,
    instant,
    prefilled,
    setPrefilled,
    roles,
    keptWithEmployer,
    disabled,
    recheckOnly,
    recheck,
    save,
    companyText,
    prompt,
    stillNeeds,
  };
}

function initialAnswerScope(group: NeedsYouAnswerGroup): NeedsYouAnswerScope {
  return group.draft?.workbench
    ? group.draft.remember
      ? "global"
      : "employer"
    : group.draft || group.lead.askReason?.eligibilityContext
      ? "employer"
      : group.suggestedScope;
}
