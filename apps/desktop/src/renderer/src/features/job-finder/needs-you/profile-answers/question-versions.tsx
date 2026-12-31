import type { NeedsYouAnswerGroup, NeedsYouTask } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { distinctRoleLabels, plural } from "../../shared/triage-format";

/** Compare the saved field details before using a shared answer. */
export function QuestionVersions({
  item,
  task,
  recipients,
  answer,
}: {
  item: Pick<NeedsYouAnswerGroup, "versions" | "applications">;
  task: NeedsYouTask;
  recipients?: readonly number[] | undefined;
  answer: string;
}) {
  const { versions } = item;
  if (!versions?.length) return null;
  const labels = distinctRoleLabels(
    item.applications.map(({ id, company, title, location }) => ({
      id,
      parts: [company, title, location],
    })),
  );
  const selected = recipients ? new Set(recipients) : undefined;
  const fields = versions
    .map(({ applicationIds, options }) => ({
      ids: selected
        ? applicationIds.filter((id) => selected.has(id))
        : applicationIds,
      options,
    }))
    .filter(({ ids }) => ids.length > 0);
  const differences = missingChoices(task, fields);
  const choice =
    answer || (differences.size === 1 ? [...differences.keys()][0] : undefined);
  const count = choice ? differences.get(choice) : 0;
  const offeredByAll =
    answer &&
    task.input === "choice" &&
    fields.every((f) => f.options.includes(answer))
      ? new Set(fields.flatMap(({ ids }) => ids)).size
      : 0;
  return (
    <div className="min-w-0 break-words text-(length:--text-small) [overflow-wrap:anywhere]">
      {count ? (
        <p data-missing-choice="">
          {plural(count, "application doesn’t", "applications don’t")} offer “
          {choice}”.
        </p>
      ) : offeredByAll > 1 ? (
        <p data-shared-choice="">
          {offeredByAll === 2 ? "Both" : `All ${offeredByAll}`} applications
          offer “{answer}”.
        </p>
      ) : differences.size ? (
        <p>Some choices are only available on certain applications.</p>
      ) : null}
      <Disclosure
        summary={
          versions.length > 1
            ? `Compare ${versions.length} versions`
            : "See the form’s wording"
        }
        summaryClassName="-ml-2"
      >
        <ul className="grid gap-3 border-l-2 border-(--surface-panel-border) pl-3">
          {versions.map((version) => (
            <li
              className="grid gap-1"
              key={JSON.stringify([version.prompt, version.options])}
            >
              <p className="font-medium">{version.prompt}</p>
              {version.options.length ? (
                <p>{version.options.join(" · ")}</p>
              ) : null}
              <VersionRoles ids={version.applicationIds} labels={labels} />
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}

function VersionRoles({
  ids,
  labels,
}: {
  ids: number[];
  labels: ReadonlyMap<number, string>;
}) {
  const roles = (
    <ul className="text-foreground-soft">
      {ids.map((id) => (
        <li key={id}>{labels.get(id)}</li>
      ))}
    </ul>
  );
  return ids.length > 3 ? (
    <Disclosure summary={`Show ${ids.length} roles`} summaryClassName="-ml-2">
      {roles}
    </Disclosure>
  ) : (
    roles
  );
}

function missingChoices(
  task: NeedsYouTask,
  fields: readonly { ids: number[]; options: string[] }[],
) {
  const differences = new Map<string, number>();
  if (task.input !== "choice") return differences;
  for (const option of task.options) {
    const missing = new Set<number>();
    for (const field of fields) {
      if (!field.options.length || field.options.includes(option)) continue;
      for (const id of field.ids) missing.add(id);
    }
    if (missing.size) differences.set(option, missing.size);
  }
  return differences;
}
