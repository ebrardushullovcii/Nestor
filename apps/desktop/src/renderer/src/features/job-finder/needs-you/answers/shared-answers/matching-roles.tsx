import type {
  NeedsYouDetails,
  NeedsYouTriageCommandOutput,
  WorkbenchDraft,
} from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { useEffect, useMemo, useState } from "react";
import { plural } from "../../../shared/triage-format";
import { formatApplications } from "../../task/task-answer-copy";

export function MatchingRoles({
  details,
  draft,
  allSites,
}: {
  details: NeedsYouDetails;
  draft: WorkbenchDraft;
  allSites: boolean;
}) {
  const answer = draft.answer.trim();
  const group = draft.workbench?.taskIds;
  // A refresh of the waiting applications invalidates every prior choice,
  // even if the task IDs and answer are unchanged.
  const scope = useMemo(
    () =>
      ({
        taskIds: group ?? [details.task.id],
        answerScope: allSites ? "global" : "remember",
        input: details.task.input,
      }) as const,
    [details, group, allSites],
  );
  type Result = NeedsYouTriageCommandOutput<"preview_answer_reuse"> | "error";
  const [preview, setPreview] = useState<{
    scope: typeof scope;
    results: Map<string, Result>;
  }>();
  const matches =
    preview?.scope === scope ? preview.results.get(answer) : undefined;

  useEffect(() => {
    let live = true;
    function show(result: Result) {
      if (!live) return;
      // Revisit fixed options immediately while refreshing from the store.
      // Never accumulate a history of typed answers.
      const fixed = scope.input === "choice" || scope.input === "boolean";
      setPreview((previous) => {
        const results = new Map(
          fixed && previous?.scope === scope ? previous.results : undefined,
        );
        results.set(answer, result);
        return { scope, results };
      });
    }
    const read = () =>
      void window.nestor.needsYou
        .triage("preview_answer_reuse", {
          taskIds: scope.taskIds,
          answer,
          answerScope: scope.answerScope,
        })
        .then(show, () => show("error"));
    const timer = scope.input === "text" ? setTimeout(read, 250) : undefined;
    if (!timer) read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [scope, answer]);

  return (
    <div className="min-h-[2lh] text-sm break-words" aria-live="polite">
      {matches === undefined ? (
        <p className="text-foreground-muted">Checking other open questions…</p>
      ) : matches === "error" ? (
        <p className="text-xs text-foreground-muted">
          Couldn’t check which other open questions match. Remembering can still
          answer them.
        </p>
      ) : matches.length === 0 ? (
        <p className="text-foreground-muted">
          No other open questions match this answer.
        </p>
      ) : matches.length === 1 ? (
        <p>
          Also answers an open question for {matches[0]!.title} at{" "}
          {matches[0]!.company}.
        </p>
      ) : (
        <Disclosure
          size="block"
          summary={`Also answers open questions for ${plural(matches.length, "role", "roles")}`}
        >
          <ul className="grid gap-1 px-2 pb-2">
            {matches.map((row) => (
              <li key={row.id}>{formatApplications([row])}</li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}
