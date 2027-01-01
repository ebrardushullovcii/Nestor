import type { NeedsYouTriage, NeedsYouTriageItem } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import type { ReactNode } from "react";
import { companiesLine, plural } from "../../../shared/triage-format";
import { CARD_CLASS, SelectBox } from "../../workbench/cards/triage-card-frame";

type ReviewGroup = {
  formText: string;
  taskIds: number[];
  members: NeedsYouTriageItem[];
};

export type WorkbenchItem = NeedsYouTriageItem & { review?: ReviewGroup };

/** The same employer field can have several task IDs. Keep each underlying
 * editor and role in reach, including after a partial answer or Undo. */
export function employerRows(triage: NeedsYouTriage): WorkbenchItem[] {
  const rows = triage.writeUpload;
  const byId = new Map(rows.map((item) => [item.task.id, item]));
  const groups = new Map<number, ReviewGroup>();
  for (const match of triage.relatedChoices ?? []) {
    if (!match.sharedCard) continue;
    const members = match.taskIds.flatMap((id) => byId.get(id) ?? []);
    if (members.length < 2) continue;
    const taskIds = members.map((m) => m.task.id);
    const review = { formText: match.formText, taskIds, members };
    for (const id of taskIds) groups.set(id, review);
  }
  if (!groups.size) return rows;
  const result: WorkbenchItem[] = [];
  const shown = new Set<ReviewGroup>();
  for (const row of rows) {
    const review = groups.get(row.task.id);
    if (!review) {
      result.push(row);
      continue;
    }
    if (shown.has(review)) continue;
    shown.add(review);
    const { members } = review;
    const applications = new Map(
      members.flatMap((m) => m.applications.map((a) => [a.id, a] as const)),
    );
    const newest = members.reduce((a, b) =>
      a.task.openedAt > b.task.openedAt ? a : b,
    );
    result.push({
      ...row,
      task: { ...row.task, openedAt: newest.task.openedAt },
      applications: [...applications.values()],
      waiting: applications.size,
      rechecking: members.every((m) => m.rechecking) ? true : undefined,
      review,
    });
  }
  return result;
}

export function EmployerReviewCard(props: {
  item: WorkbenchItem;
  review: ReviewGroup;
  selected: boolean;
  busy: boolean;
  onSelect: (on: boolean) => void;
  onReview: () => void;
  renderMember: (item: NeedsYouTriageItem) => ReactNode;
  inputRef: (node: HTMLButtonElement | null) => void;
}) {
  const { item, review } = props;
  return (
    <article
      aria-label={review.formText}
      className={CARD_CLASS}
      data-card-key={`write:${item.task.id}`}
    >
      <div className="flex min-w-0 items-start gap-3">
        <SelectBox
          label={review.formText}
          checked={props.selected}
          onChange={props.onSelect}
        />
        <div className="grid min-w-0 gap-2">
          <p className="text-sm text-foreground-muted">
            {companiesLine(item.companies)} ·{" "}
            {plural(item.waiting, "role", "roles")}
          </p>
          <p className="whitespace-pre-wrap break-words font-medium">
            {review.formText}
          </p>
          <p className="text-sm text-foreground-muted">
            Choose which roles to answer. You can give a different answer for
            each.
          </p>
          <Button
            className="w-fit"
            disabled={props.busy}
            ref={props.inputRef}
            onClick={props.onReview}
          >
            Review {plural(item.waiting, "role", "roles")}
          </Button>
        </div>
      </div>
      <Disclosure summary="Show original questions and individual actions">
        <div className="grid gap-3">
          {review.members.map(props.renderMember)}
        </div>
      </Disclosure>
    </article>
  );
}
