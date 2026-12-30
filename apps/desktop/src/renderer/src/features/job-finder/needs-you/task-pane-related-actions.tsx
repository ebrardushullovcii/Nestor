import type { NeedsYouDetails, NeedsYouTask } from "@nestor/contracts";
import { ActionMenu } from "../shared/action-menu";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { TextLink } from "@renderer/components/ui/text-link";
import type { RefObject } from "react";
import { Link } from "react-router-dom";
import type { AnswerReceipt } from "./answer-receipt";

export function TaskPaneRelatedActions({
  details,
  props,
  task,
  busy,
  act,
  saves,
  unsaved,
  saveDraft,
  live,
  id,
  onEditing,
}: {
  details: NeedsYouDetails;
  props: {
    id: number;
    forApplicationId?: number | null;
    pendingProgress?: boolean;
    onPrepared?: ((available: boolean) => void) | undefined;
    onEditing: (editing: boolean) => void;
    onResolved: (id: number, message: string, answer?: AnswerReceipt) => void;
    onMissing?: (id: number) => void;
    onPark?: (id: number, parked: boolean) => Promise<boolean>;
  };
  task: NeedsYouTask;
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  saves: RefObject<Promise<void>>;
  unsaved: RefObject<boolean>;
  saveDraft: () => Promise<void>;
  live: RefObject<boolean>;
  id: number;
  onEditing: (editing: boolean) => void;
}) {
  return (
    <>
      {details.applications.length > 1 ? (
        <Disclosure
          summary={`Progress and send status for ${details.applications.length} applications`}
        >
          <ul className="grid gap-2 px-2 pb-2 text-sm">
            {details.applications.map((application) => (
              <li key={application.id} className="break-words">
                <TextLink asChild>
                  <Link
                    to={`/job-finder/applications?jobId=${application.jobId}`}
                  >
                    {application.title} at {application.company}
                    {application.location ? ` · ${application.location}` : ""}
                  </Link>
                </TextLink>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {props.onPark ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-foreground-soft">
          <span className="min-w-44 flex-1">
            {task.parkedAt
              ? details.applications.length > 1
                ? `These ${details.applications.length} applications are waiting. Other roles can continue.`
                : "This application stays here while other roles can continue."
              : details.applications.length > 1
                ? `Parking sets this aside for all ${details.applications.length} applications.`
                : "You can set this aside and keep your progress."}
          </span>
          <ActionMenu
            label="Task actions"
            disabled={busy}
            actions={[
              {
                label: task.parkedAt ? "Unpark" : "Park for later",
                onSelect: () =>
                  void act(async () => {
                    // Persist any pending text before changing the task in both views.
                    await saves.current;
                    if (unsaved.current) await saveDraft();
                    if (!live.current) return;
                    const changed = await props.onPark?.(id, !task.parkedAt);
                    if (changed && live.current) onEditing(false);
                  }),
              },
            ]}
          />
        </div>
      ) : null}
    </>
  );
}
