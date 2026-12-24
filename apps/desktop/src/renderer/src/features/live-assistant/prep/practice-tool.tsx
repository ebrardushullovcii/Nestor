import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import type { Draft } from "../setup/call-details";
import { PracticeRound } from "./practice-round";

/** With the prep chat's own suggestions: practice answers. */
export function PracticeTool(props: {
  /** An AI model is set up. */
  ready: boolean;
  draft: Draft;
}) {
  const [open, show] = useState(false);
  return (
    <>
      <Button
        variant="soft"
        size="sm"
        type="button"
        disabled={!props.ready}
        onClick={() => show(true)}
      >
        Practice with me
      </Button>
      {open ? (
        <Dialog
          open
          title="Practice with me"
          size="md"
          onClose={() => show(false)}
        >
          <PracticeRound draft={props.draft} />
        </Dialog>
      ) : null}
    </>
  );
}
