import { AnswerProgress } from "./answer-progress";
import { AnswerTogether } from "./answer-together";
import { ParkedNeedsItems } from "./parked-needs-items";
import { TriageQuickActions } from "./triage-quick-actions";
import { TriageSelectedActions } from "./triage-selected-actions";

/** A double click can land on a different employer after the first answer saves. */

/**
 * Show shared questions first, followed by employer-specific decisions,
 * browser steps and any writing or files the person still needs to supply.
 */
import { TriageBuckets } from "./triage-buckets";
import {
  useTriageWorkbench,
  type TriageWorkbenchProps,
} from "./use-triage-workbench";
export function TriageWorkbench(props: TriageWorkbenchProps) {
  const {
    triage,
    refresh,
    followUp: { recipients, setRecipients },
  } = props;
  const model = useTriageWorkbench(props);
  const { editor, picked, sections, focus, bulk, skip } = model;
  const { together, setTogether, busy } = editor;
  const { toggle, quickGroups, archivable, questions } = picked;
  const { empty } = sections;
  const { chosen } = focus;
  const { park } = bulk;
  return (
    <div className="grid gap-6 pb-16" data-needs-workbench>
      {together && (
        <AnswerTogether
          taskIds={together.taskIds}
          formText={together.formText}
          refresh={refresh}
          onClose={() => setTogether(undefined)}
          onUndo={props.followUp.onUndo}
          onSaved={(roles, undoId) => {
            setRecipients(roles, undoId);
            toggle(together.taskIds, false);
          }}
        />
      )}
      <AnswerProgress
        recipients={recipients}
        onDismiss={() => props.followUp.dismiss(recipients)}
        retained={props.followUp.retained}
      />
      {props.notices}
      {empty && (!props.notices || triage.parked.length > 0) ? (
        <p className="py-10 text-center text-foreground-soft" role="status">
          {triage.parked.length
            ? props.notices
              ? "No open form questions. Parked items wait below."
              : "Nothing else needs you. Parked items wait below."
            : recipients.length
              ? "You’re all caught up — nothing else needs you right now."
              : "Nothing needs you."}
        </p>
      ) : null}
      {quickGroups.length ||
      chosen.length ||
      archivable.length ||
      questions.length ? (
        <div
          aria-label="Bulk actions"
          className="sticky top-0 z-10 grid gap-3 border-b border-(--surface-panel-border) bg-background py-3"
          role="toolbar"
        >
          <TriageQuickActions {...picked} {...focus} {...sections} />
          <TriageSelectedActions
            {...picked}
            {...focus}
            {...editor}
            {...bulk}
            skip={skip}
          />
        </div>
      ) : null}

      <TriageBuckets model={model} />
      {triage.parked.length ? (
        <ParkedNeedsItems triage={triage} busy={busy} park={park} skip={skip} />
      ) : null}
    </div>
  );
}
