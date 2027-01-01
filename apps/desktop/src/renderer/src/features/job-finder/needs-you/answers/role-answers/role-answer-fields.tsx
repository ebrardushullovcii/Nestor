import type { WaitingQuestion } from "@nestor/contracts";
import type { Dispatch, JSX, Ref, RefObject, SetStateAction } from "react";
import { Link } from "react-router-dom";
import { plainText } from "../../../shared/notices/handoff-text";
import { itemDetailsRoute } from "../../../shared/triage-format";
import type { Field, Flush, Role } from "../../list/rows/waiting-roles";

export function RoleAnswerFields({
  shown,
  AnswerField,
  busy,
  remembered,
  setRemembered,
  destinations,
  setDestinations,
  flushes,
  setValues,
}: {
  shown: Role;
  AnswerField: ({
    field,
    disabled,
    onChange,
    chosen,
    onRecipients,
    remember,
    onRemember,
    saveRef,
  }: {
    field: Field;
    disabled: boolean;
    onChange: (answer: string) => void;
    chosen: WaitingQuestion[];
    onRecipients: (rows: WaitingQuestion[]) => void;
    remember: boolean;
    onRemember: (checked: boolean) => void;
    saveRef: Ref<Flush>;
  }) => JSX.Element;
  busy: boolean;
  remembered: Set<number>;
  setRemembered: Dispatch<SetStateAction<Set<number>>>;
  destinations: Map<number, WaitingQuestion[]>;
  setDestinations: Dispatch<SetStateAction<Map<number, WaitingQuestion[]>>>;
  flushes: RefObject<Map<number, Flush>>;
  setValues: Dispatch<SetStateAction<Map<number, string>>>;
}) {
  return shown.fields.map((field) =>
    field.held ? (
      <div key={field.question.taskId} className="grid gap-1 text-sm">
        <p className="font-medium">{plainText(field.question.prompt)}</p>
        <p>
          There’s a draft for another selection.{" "}
          <Link
            className="underline"
            to={itemDetailsRoute(field.question.taskId)}
          >
            Review the draft
          </Link>
        </p>
      </div>
    ) : (
      <AnswerField
        key={field.question.taskId}
        field={field}
        disabled={busy}
        remember={remembered.has(field.question.taskId)}
        onRemember={(checked) =>
          setRemembered((current) => {
            const next = new Set(current);
            if (checked) next.add(field.question.taskId);
            else next.delete(field.question.taskId);
            return next;
          })
        }
        chosen={destinations.get(field.question.taskId) ?? []}
        onRecipients={(rows) =>
          setDestinations((prev) =>
            new Map(prev).set(field.question.taskId, rows),
          )
        }
        saveRef={(flush) => {
          if (flush) flushes.current.set(field.question.taskId, flush);
          else flushes.current.delete(field.question.taskId);
        }}
        onChange={(answer) =>
          setValues((previous) =>
            new Map(previous).set(field.question.taskId, answer),
          )
        }
      />
    ),
  );
}
