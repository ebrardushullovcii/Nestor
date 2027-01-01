import { Redo2, Undo2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { modShortcut } from "../../../lists";

/** Undo and redo for the resume's text, in one place in every view of it. */
export function ResumeHistoryTools(props: {
  busy: boolean;
  undo: (() => void) | null | undefined;
  redo: (() => void) | null | undefined;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Button
        aria-label="Undo resume edit"
        disabled={props.busy || !props.undo}
        onClick={props.undo ?? undefined}
        size="icon-sm"
        title={`Undo resume edit (${modShortcut("Z")})`}
        type="button"
        variant="ghost"
      >
        <Undo2 aria-hidden />
      </Button>
      <Button
        aria-label="Redo resume edit"
        disabled={props.busy || !props.redo}
        onClick={props.redo ?? undefined}
        size="icon-sm"
        title={`Redo resume edit (${modShortcut("Shift + Z")})`}
        type="button"
        variant="ghost"
      >
        <Redo2 aria-hidden />
      </Button>
    </span>
  );
}
