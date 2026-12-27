import { Pencil, X } from "lucide-react";
import { shortcutHint } from "../shared/shortcut-labels";
import { pressed } from "../shared/pressed";
import { QuietButton } from "../shared/quiet-button";

/** In the corner, away from Answer: a hurried miss must not throw the question away. */
export function CardCorner(props: {
  edit: () => void;
  dismiss: () => void;
  dismissShortcut: string | null | undefined;
}) {
  return (
    <>
      <QuietButton
        icon={Pencil}
        aria-label="Edit question"
        hint="Edit before answering"
        onClick={props.edit}
      />
      <QuietButton
        icon={X}
        aria-label="Dismiss question"
        hint={shortcutHint("Dismiss", props.dismissShortcut)}
        onClick={pressed(props.dismiss)}
      />
    </>
  );
}
