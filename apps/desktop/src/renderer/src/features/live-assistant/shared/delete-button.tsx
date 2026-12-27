import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { pressed } from "./pressed";

interface Asks {
  /** The question, what goes with it, and the button that does it. */
  title: string;
  description: string;
  sure: string;
  act: () => void;
}

/** Asks in a window of its own, so pressing twice in one place deletes nothing. */
export function SureDialog(
  props: Asks & { open: boolean; show: (open: boolean) => void },
) {
  const { open, show } = props;
  return (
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
          <Button size="sm" variant="soft" onClick={() => show(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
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
  );
}

export function DeleteButton(
  props: Asks & {
    children: ReactNode;
    className?: string;
    disabled?: boolean;
  },
) {
  const [open, show] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="soft"
        className={props.className}
        disabled={props.disabled}
        onClick={() => show(true)}
      >
        {props.children}
      </Button>
      <SureDialog {...props} open={open} show={show} />
    </>
  );
}
