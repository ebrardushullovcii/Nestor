import { LIVE_EXAMPLE_LIMITS } from "@nestor/contracts";
import { BookmarkCheck, BookmarkPlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { ExampleFields, type Example } from "../prep/my-examples";
import { Problem, useAttempt } from "../shared/attempt";
import { useLiveValue } from "../state/live-store";

/** Whole words, as many as fit. */
function cut(text: string, limit: number) {
  if (text.length <= limit) return text;
  const start = text.slice(0, limit - 1);
  return start.slice(0, Math.max(start.lastIndexOf(" "), limit / 2)) + "…";
}

/** Keeps a good answer in "My examples", after a look at its words. */
export function SaveExample(props: { question: string; text: string }) {
  const [example, edit] = useState<Example | null>(null);
  const title = cut(props.question, LIVE_EXAMPLE_LIMITS.title);
  const body = cut(props.text, LIVE_EXAMPLE_LIMITS.body);
  // Also after the page was left: the same answer isn't saved twice.
  const known = useLiveValue(({ settings }) =>
    settings.interviewTools.stories?.some(
      (story) => story.title === title && story.body === body,
    ),
  );
  const [justSaved, setSaved] = useState(false);
  const saved = justSaved || !!known;
  const Icon = saved ? BookmarkCheck : BookmarkPlus;
  const open = () =>
    edit({
      id: crypto.randomUUID(),
      title,
      body,
    });
  return (
    <>
      {/* Not `disabled`: the keyboard comes back to it from the dialog. */}
      <Button
        size="sm"
        variant="soft"
        aria-disabled={saved || undefined}
        onClick={saved ? undefined : open}
      >
        <Icon /> {saved ? "Saved in My examples" : "Save as example"}
      </Button>
      {example ? (
        <ExampleDialog
          example={example}
          edit={edit}
          close={() => edit(null)}
          saved={() => {
            setSaved(true);
            edit(null);
          }}
        />
      ) : null}
    </>
  );
}

function ExampleDialog(props: {
  example: Example;
  edit: (example: Example) => void;
  close: () => void;
  saved: () => void;
}) {
  const { example, close } = props;
  const stories = useLiveValue((view) => view.settings.interviewTools.stories);
  const [busy, setBusy] = useState(false);
  const { attempt, problem } = useAttempt();
  const full = (stories?.length ?? 0) >= LIVE_EXAMPLE_LIMITS.entries;
  const clean = {
    ...example,
    title: example.title.trim(),
    body: example.body.trim(),
  };
  async function save() {
    setBusy(true);
    const done = await attempt(() =>
      window.nestor.liveAssistant.updateSettings({
        interviewTools: { stories: [clean, ...(stories ?? [])] },
      }),
    );
    setBusy(false);
    if (done) props.saved();
  }
  return (
    <Dialog
      open
      size="md"
      title="Save as example"
      description="Change anything that isn’t true for you. You find it in Prep, under My examples."
      onClose={close}
      footer={
        <>
          <Button size="sm" variant="soft" onClick={close}>
            Cancel
          </Button>
          <Button
            size="sm"
            pending={busy}
            disabled={full || !stories || !clean.title || !clean.body}
            onClick={() => void save()}
          >
            Save example
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <ExampleFields example={example} edit={props.edit} />
        <Problem
          text={
            full
              ? `You have ${LIVE_EXAMPLE_LIMITS.entries} examples, which is the most there can be. Remove one in Prep first.`
              : problem
          }
        />
      </div>
    </Dialog>
  );
}
