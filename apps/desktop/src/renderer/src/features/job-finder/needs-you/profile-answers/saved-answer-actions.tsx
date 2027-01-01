import type { SavedFormAnswer } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, SetStateAction } from "react";
import { ActionMenu, type MenuAction } from "../../shared/tools/action-menu";
import { fallbackProblem } from "../answers/fields/option-fallback-field";
import { describeError } from "../task/task-answer-copy";

export function SavedAnswerActions({
  value,
  busy,
  answer,
  fallback,
  setBusy,
  setError,
  props,
}: {
  value: SavedFormAnswer;
  busy: boolean;
  answer: string;
  fallback: string | null;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  props: {
    id: number;
    onEditing: (editing: boolean) => void;
    onSaved: (message: string) => void;
    onForget: (ids: number[]) => Promise<void>;
    onMissing?: (id: number) => void;
  };
}) {
  const forget: MenuAction = {
    label: "Forget answer",
    destructive: true,
    onSelect: () => {
      setBusy(true);
      void props
        .onForget([props.id])
        .catch((reason) => setError(describeError(reason)))
        .finally(() => setBusy(false));
    },
  };
  return (
    <div className="flex gap-2">
      {value.input !== "file" ? (
        <Button
          disabled={
            busy || !answer.trim() || fallbackProblem(answer, fallback) !== null
          }
          onClick={() => {
            setBusy(true);
            setError(null);
            void window.nestor.needsYou
              .run("save_form_answer", {
                id: props.id,
                answer,
                optionFallback:
                  fallback === null
                    ? null
                    : {
                        primary: answer.trim(),
                        fallback: fallback.trim(),
                        whenNeitherOffered: "skip_application",
                      },
              })
              .then(({ saved }) => {
                if (!saved) throw new Error("This answer no longer exists.");
                props.onEditing(false);
                props.onSaved("Saved answer updated.");
              })
              .catch((reason) => setError(describeError(reason)))
              .finally(() => setBusy(false));
          }}
        >
          Save answer
        </Button>
      ) : null}
      <ActionMenu
        label="Saved answer actions"
        disabled={busy}
        actions={[forget]}
      />
    </div>
  );
}
