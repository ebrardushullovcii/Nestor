import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { pressed } from "./pressed";

/** Asks in a window of its own, so pressing twice in one place deletes nothing. */
export function DeleteButton(props: {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  /** The question, what goes with it, and the button that does it. */
  title: string;
  description: string;
  sure: string;
  act: () => void;
}) {
  const [open, show] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className={props.className}
        disabled={props.disabled}
        onClick={() => show(true)}
      >
        {props.children}
      </Button>
      <Dialog
        title={props.title}
        description={props.description}
        open={open}
        size="sm"
        // Else a double click on what opened it closes it again.
        ignoreOutside
        onClose={() => show(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => show(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={pressed(() => {
                show(false);
                props.act();
              })}
            >
              {props.sure}
            </Button>
          </>
        }
      />
    </>
  );
}
