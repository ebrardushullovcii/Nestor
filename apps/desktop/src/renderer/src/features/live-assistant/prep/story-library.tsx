import { useState } from "react";
import { DeleteButton } from "../shell/delete-button";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import type { LiveAssistantSettings } from "@nestor/contracts";
import { useLiveValue } from "../state/live-store";

type Stories = LiveAssistantSettings["interviewTools"]["stories"];
const NONE: Stories = [];
const empty = { id: "", title: "", body: "" };

function useLibrary(added: () => void) {
  const stories =
    useLiveValue(({ settings }) => settings.interviewTools.stories) ?? NONE;
  // The first one is what they came to write.
  const [editing, edit] = useState<Stories[number] | undefined>(
    stories.length ? undefined : empty,
  );
  const [busy, setBusy] = useState(false);
  const [message, report] = useState("");
  async function save(next: Stories) {
    setBusy(true);
    try {
      await window.nestor.liveAssistant.updateSettings({
        interviewTools: { stories: next },
      });
      edit(undefined);
      report("Saved.");
      if (!stories.length) added();
    } catch {
      report("Couldn’t save this example. Keep up to 50 examples.");
    } finally {
      setBusy(false);
    }
  }
  return { editing, edit, message, report, busy, save, stories };
}
function StoryEditor({
  library,
  editing,
}: {
  library: ReturnType<typeof useLibrary>;
  editing: Stories[number];
}) {
  const { edit, message, busy, save, stories } = library;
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
      <Input
        aria-label="Example title"
        placeholder="Project or achievement"
        value={editing.title}
        maxLength={80}
        onChange={(e) => edit({ ...editing, title: e.target.value })}
      />
      <Textarea
        className="min-h-36"
        aria-label="Experience"
        placeholder="What was the problem? What did you do, and what changed?"
        value={editing.body}
        maxLength={2000}
        onChange={(e) => edit({ ...editing, body: e.target.value })}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          pending={busy}
          disabled={!editing.title.trim() || !editing.body.trim()}
          onClick={submit}
        >
          Save example
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => edit(undefined)}
        >
          Cancel
        </Button>
        {editing.id ? (
          <DeleteButton
            className="ml-auto"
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
      </div>
      <p role="status">{message}</p>
    </div>
  );
}

/** What they wrote down about their work, to add to and edit. */
export function StoryLibrary(props: {
  /** The first one was saved. */
  added: () => void;
}) {
  const library = useLibrary(props.added);
  const { editing, edit, report, message, stories } = library;
  if (editing) return <StoryEditor library={library} editing={editing} />;
  return (
    <div className="grid gap-3 text-sm">
      <p className="text-muted-foreground">
        Stories from your work, saved on this device. Your AI gets them only in
        calls where “My examples” is on.
      </p>
      <Button
        size="sm"
        variant="soft"
        className="justify-self-start"
        onClick={() => {
          report("");
          edit(empty);
        }}
      >
        New example
      </Button>
      <span role="status" className="text-xs">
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
            <Button
              size="xs"
              variant="soft"
              onClick={() => {
                report("");
                edit(story);
              }}
            >
              Edit
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
