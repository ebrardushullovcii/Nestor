import { useState } from "react";
import {
  type LiveAssistantSettings,
  LIVE_EXAMPLE_LIMITS,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import { DeleteButton } from "../shared/delete-button";
import { useLiveValue } from "../state/live-store";

type Stories = LiveAssistantSettings["interviewTools"]["stories"];
const NONE: Stories = [];
const empty = { id: "", title: "", body: "" };

function useLibrary({
  added,
  close,
}: {
  added: () => void;
  close: () => void;
}) {
  const stories =
    useLiveValue(({ settings }) => settings.interviewTools.stories) ?? NONE;
  // The first one is what they came to write.
  const [editing, edit] = useState<Stories[number] | undefined>(
    stories.length ? undefined : empty,
  );
  const [busy, setBusy] = useState(false);
  const [message, report] = useState("");
  // The button that opened a form is gone while it is open.
  const [returned, setReturned] = useState(false);
  function leave() {
    setReturned(true);
    edit(undefined);
  }
  async function save(next: Stories) {
    setBusy(true);
    try {
      await window.nestor.liveAssistant.updateSettings({
        interviewTools: { stories: next },
      });
      leave();
      report("Saved.");
      if (!stories.length) added();
    } catch {
      report("Couldn’t save this example. Keep up to 50 examples.");
    } finally {
      setBusy(false);
    }
  }
  return {
    editing,
    edit: (story: Stories[number]) => {
      setReturned(true);
      report("");
      edit(story);
    },
    write: edit,
    /** Without an example there is no list to go back to. */
    cancel: stories.length ? leave : close,
    returned,
    message,
    busy,
    save,
    stories,
  };
}
function StoryEditor({
  library,
  editing,
}: {
  library: ReturnType<typeof useLibrary>;
  editing: Stories[number];
}) {
  const { write, cancel, returned, message, busy, save, stories } = library;
  const submit = () => {
    const clean = {
      ...editing,
      id: editing.id || crypto.randomUUID(),
      title: editing.title.trim(),
      body: editing.body.trim(),
    };
    void save(
      editing.id
        ? stories.map((item) => (item.id === clean.id ? clean : item))
        : [clean, ...stories],
    );
  };
  return (
    <div className="grid gap-3">
      {!stories.length ? (
        <p className="text-sm text-foreground-soft">
          Save a story from your work on this device. Saving turns on “My
          examples” for this call and its prep chat.
        </p>
      ) : null}
      <ExampleFields example={editing} edit={write} autoFocus={returned} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {editing.id ? (
          <DeleteButton
            className="mr-auto"
            disabled={busy}
            title="Remove this example?"
            description="This deletes it from your examples."
            sure="Remove example"
            act={() =>
              void save(stories.filter((item) => item.id !== editing.id))
            }
          >
            Remove
          </DeleteButton>
        ) : null}
        <Button variant="soft" size="sm" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          pending={busy}
          disabled={!editing.title.trim() || !editing.body.trim()}
          onClick={submit}
        >
          Save example
        </Button>
      </div>
      <p role="status" className="empty:absolute">
        {message}
      </p>
    </div>
  );
}

/** What they wrote down about their work, to add to and edit. */
export function MyExamples(props: {
  /** The first one was saved. */
  added: () => void;
  close: () => void;
}) {
  const library = useLibrary(props);
  const { editing, edit, returned, message, stories } = library;
  if (editing) return <StoryEditor library={library} editing={editing} />;
  return (
    <div className="grid gap-3 text-sm">
      <p className="text-muted-foreground">
        Saved on this device. Your AI receives these stories for prep and live
        answers when “My examples” is on.
      </p>
      <Button
        size="sm"
        variant="soft"
        className="justify-self-start"
        autoFocus={returned}
        onClick={() => edit(empty)}
      >
        New example
      </Button>
      <span role="status" className="text-xs empty:absolute">
        {message}
      </span>
      {stories.map((story) => (
        <div
          key={story.id}
          className="grid gap-2 border-t border-(--border-subtle) pt-3"
        >
          <strong>{story.title}</strong>
          <p className="whitespace-pre-wrap break-words">{story.body}</p>
          <div className="flex gap-1">
            <Button size="xs" variant="soft" onClick={() => edit(story)}>
              Edit
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}

export type Example =
  LiveAssistantSettings["interviewTools"]["stories"][number];

/** The name and the words of one of "My examples". */
export function ExampleFields(props: {
  example: Example;
  edit: (example: Example) => void;
  autoFocus?: boolean;
}) {
  const { example, edit } = props;
  return (
    <>
      <Input
        autoFocus={props.autoFocus}
        aria-label="Example title"
        placeholder="Project or achievement"
        value={example.title}
        maxLength={LIVE_EXAMPLE_LIMITS.title}
        onChange={(e) => edit({ ...example, title: e.target.value })}
      />
      <Textarea
        className="min-h-36"
        aria-label="Experience"
        placeholder="What was the problem? What did you do, and what changed?"
        value={example.body}
        maxLength={LIVE_EXAMPLE_LIMITS.body}
        onChange={(e) => edit({ ...example, body: e.target.value })}
      />
    </>
  );
}
