import { useState, type ReactNode } from "react";
import type { LiveAssistantSettings } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import type { CallWorkspace } from "../state/use-call-workspace";
import { StoryLibrary } from "./story-library";
import { PracticeRound } from "./practice-round";

function Tool({ label, children }: { label: string; children: ReactNode }) {
  const [open, show] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => show(true)}
      >
        {label}
      </Button>
      {open ? (
        <Dialog open title={label} size="md" onClose={() => show(false)}>
          {children}
        </Dialog>
      ) : null}
    </>
  );
}

/** With the prep chat's own suggestions: practise answers, and pick examples to use. */
export function PrepTools({
  workspace,
  settings,
}: {
  workspace: CallWorkspace;
  settings: LiveAssistantSettings;
}) {
  const { draft, change } = workspace;
  return (
    <>
      <Tool label="Practice with me">
        <PracticeRound draft={draft} />
      </Tool>
      <Tool label="My examples">
        <StoryLibrary
          stories={settings.interviewTools.stories}
          draft={draft}
          change={change}
        />
      </Tool>
    </>
  );
}
