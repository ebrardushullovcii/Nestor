import {
  waitingQuestionKey,
  type AssistantMessagePart,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import type { Ref } from "react";
import { InlineAnswer } from "../../needs-you/answers/fields/inline-answer";
import { reviewRole } from "../../needs-you/answers/reviewed-answer-error";

type Card = Extract<AssistantMessagePart, { type: "suggested_answers" }>;
type Suggestion = Card["suggestions"][number];

type Group = {
  key: string;
  rows: Suggestion[];
};

// Group the original suggestions, not just the ones still open. Otherwise a
// partial save could move an edit to a different group or lose it altogether.
export function groupSuggestions(suggestions: Suggestion[]) {
  const groups = new Map<string, Group>();
  const groupFor = new Map<string, string>();
  for (const row of suggestions) {
    const identity = JSON.stringify([
      row.taskId,
      row.openedAt,
      row.sharedFromApplicationId ?? [row.company, row.title],
      row.prompt,
      row.fieldPrompts,
      row.input,
      row.options,
      row.scope,
      row.askReason,
      row.answer,
      row.evidence,
    ]);
    const key = waitingQuestionKey(row);
    const group: Group = groups.get(identity) ?? {
      key: "shared/" + key,
      rows: [],
    };
    group.rows.push(row);
    groups.set(identity, group);
    groupFor.set(key, group.key);
  }
  return { groups: [...groups.values()], groupFor };
}

export function SuggestedAnswerReview({
  group,
  reasons,
  selected,
  edits,
  disabled,
  failedKey,
  failedEditor,
  onEdit,
  onSelect,
}: {
  group: Group;
  reasons: Map<string, string | null>;
  selected: Set<string>;
  edits: Map<string, string>;
  disabled: boolean;
  failedKey: string | undefined;
  failedEditor: Ref<HTMLElement>;
  onEdit: (key: string, value?: string) => void;
  onSelect: (key: string, on: boolean) => void;
}) {
  const visible = group.rows.filter((row) =>
    reasons.has(waitingQuestionKey(row)),
  );
  const first = visible[0];
  if (!first) return null;
  const shared = group.rows.length > 1;
  const common = edits.get(group.key) ?? first.answer;
  const count = visible.filter((row) => {
    const key = waitingQuestionKey(row);
    return !reasons.get(key) && !edits.has(key);
  }).length;
  const scope = [first.scope.country, first.scope.siteOrigin]
    .filter(Boolean)
    .join(" · ");
  const sharedError =
    failedKey &&
    !edits.has(failedKey) &&
    visible.some((row) => waitingQuestionKey(row) === failedKey);
  const editor = count > 0 && (
    <>
      {shared && (
        <p className="text-sm text-foreground-muted">
          {count === 1
            ? "Answer for 1 role"
            : `Shared answer for ${count} roles`}
        </p>
      )}
      <InlineAnswer
        review
        ref={sharedError ? failedEditor : undefined}
        long="expand"
        question={first}
        value={common}
        disabled={disabled}
        onChange={(answer) => onEdit(group.key, answer)}
      />
      {common === first.answer ? (
        <p className="text-sm text-foreground-soft">{first.evidence}</p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-foreground-muted">Edited by you</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onEdit(group.key)}
          >
            Restore suggestion
          </Button>
        </div>
      )}
    </>
  );
  return (
    <article
      className="grid min-w-0 gap-2 border-t border-(--surface-panel-border) py-3 break-words"
      data-answer-review={shared ? undefined : waitingQuestionKey(first)}
      data-answer-group={shared ? group.key : undefined}
    >
      <h4 className="font-medium">{first.prompt}</h4>
      {first.fieldPrompts
        .filter((field) => field !== first.prompt)
        .map((field) => (
          <p className="text-sm" key={field}>
            {field}
          </p>
        ))}
      {scope && <p className="text-xs text-foreground-muted">{scope}</p>}
      {shared && editor}

      {visible.map((row) => (
        <AnswerRoleReview
          key={waitingQuestionKey(row)}
          row={row}
          state={{
            reasons,
            shared,
            common,
            edits,
            selected,
            disabled,
            failedKey,
            failedEditor,
            onSelect,
            onEdit,
          }}
        />
      ))}
      {!shared && editor}
    </article>
  );
}

type AnswerRoleReviewState = Pick<
  Parameters<typeof SuggestedAnswerReview>[0],
  | "reasons"
  | "edits"
  | "selected"
  | "disabled"
  | "failedKey"
  | "failedEditor"
  | "onSelect"
  | "onEdit"
> & {
  shared: boolean;
  common: string;
};

function AnswerRoleReview({
  row,
  state,
}: {
  row: Suggestion;
  state: AnswerRoleReviewState;
}) {
  const {
    reasons,
    shared,
    common,
    edits,
    selected,
    disabled,
    failedKey,
    failedEditor,
    onSelect,
    onEdit,
  } = state;
  const key = waitingQuestionKey(row);
  const reason = reasons.get(key);
  const role = reviewRole(row);
  const separate = edits.get(key);
  return (
    <div
      data-answer-review={shared ? key : undefined}
      className="grid min-w-0 gap-1"
    >
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
          {!reason && (
            <Checkbox
              aria-label={`Use answer for ${role} — ${row.prompt}`}
              checked={selected.has(key)}
              disabled={disabled}
              onCheckedChange={(on) => onSelect(key, on === true)}
            />
          )}
          <span className="min-w-0">{role}</span>
        </label>
        {shared && !reason && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() =>
              onEdit(key, separate === undefined ? common : undefined)
            }
          >
            {separate === undefined ? "Edit separately" : "Use shared answer"}
          </Button>
        )}
      </div>
      {key === failedKey && (
        <p data-answer-error className="text-sm text-danger">
          {shared && separate === undefined
            ? "Edit the shared answer, change it for this role or uncheck this role."
            : "Edit this answer or uncheck this role."}
        </p>
      )}
      {reason ? (
        <p className="text-sm text-foreground-muted">{reason}</p>
      ) : separate !== undefined ? (
        <InlineAnswer
          review
          ref={key === failedKey ? failedEditor : undefined}
          long="expand"
          question={{ ...row, prompt: `${row.prompt} — ${role}` }}
          value={separate}
          disabled={disabled}
          onChange={(answer) => onEdit(key, answer)}
        />
      ) : null}
    </div>
  );
}
