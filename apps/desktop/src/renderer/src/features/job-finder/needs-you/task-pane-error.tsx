import type { NeedsYouDetails, WorkbenchDraft } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, RefObject, SetStateAction } from "react";

export function TaskPaneError({
  error,
  conflict,
  busy,
  act,
  id,
  latest,
  setDraft,
  setDetails,
  unsaved,
  onEditing,
}: {
  error: string | null;
  conflict: RefObject<boolean>;
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  id: number;
  latest: RefObject<WorkbenchDraft>;
  setDraft: Dispatch<SetStateAction<WorkbenchDraft>>;
  setDetails: Dispatch<SetStateAction<NeedsYouDetails | null>>;
  unsaved: RefObject<boolean>;
  onEditing: (editing: boolean) => void;
}) {
  return error ? (
    <div className="mt-4 grid gap-3">
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
      {conflict.current ? (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              const value = await window.nestor.needsYou.run("get_need", {
                id,
              });
              const restored = value?.draft ?? {
                answer: "",
                remember: false,
                revision: 0,
              };
              latest.current = restored;
              setDraft(restored);
              setDetails(value);
              conflict.current = false;
              unsaved.current = false;
              onEditing(false);
            })
          }
        >
          Reload saved draft
        </Button>
      ) : null}
    </div>
  ) : null;
}
