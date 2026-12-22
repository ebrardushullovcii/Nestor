import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import {
  LIVE_CONTEXT_LIMIT,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import type { Draft } from "../setup/call-details";

type Stories = LiveAssistantSettings["interviewTools"]["stories"];
const empty = { id: "", title: "", body: "" };

function useLibrary({
  stories,
  draft,
  change,
}: {
  stories: Stories;
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
}) {
  const [editing, edit] = useState<Stories[number]>();
  const [busy, setBusy] = useState(false);
  const [message, report] = useState("");
  async function save(next: Stories) {
    setBusy(true);
    try {
      await window.nestor.liveAssistant.updateSettings({
        interviewTools: { stories: next },
      });
      edit(undefined);
      report("Library updated.");
    } catch {
      report("Couldn’t save this example. Keep up to 50 examples.");
    } finally {
      setBusy(false);
    }
  }
  function insert(story: Stories[number]) {
    const example = story.title + " — " + story.body;
    if (draft.context.includes(example))
      return report("Already included in this call.");
    const context = [draft.context.trim(), example]
      .filter(Boolean)
      .join("\n\n");
    if (context.length > LIVE_CONTEXT_LIMIT)
      return report("Your notes for this call are full. Shorten them first.");
    change({ context });
    report("Added to About this call. Edit or remove it there.");
  }
  return { editing, edit, message, report, busy, save, insert, stories };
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
          <Remove
            disabled={busy}
            remove={() =>
              void save(stories.filter((item) => item.id !== editing.id))
            }
          />
        ) : null}
      </div>
      <p role="status">{message}</p>
    </div>
  );
}

export function StoryLibrary(props: Parameters<typeof useLibrary>[0]) {
  const library = useLibrary(props);
  const { editing, edit, report, message, stories, insert } = library;
  if (editing) return <StoryEditor library={library} editing={editing} />;
  return (
    <div className="grid gap-3 text-sm">
      <p className="text-muted-foreground">
        Saved on this device. Only examples you add to the call context go to
        AI. Editing the library leaves existing copies unchanged.
      </p>
      <Button
        size="sm"
        variant="outline"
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
            <Button variant="outline" size="xs" onClick={() => insert(story)}>
              Add to call
            </Button>
            <Button
              size="xs"
              variant="ghost"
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

function Remove({
  remove,
  disabled,
}: {
  remove: () => void;
  disabled: boolean;
}) {
  const [confirm, set] = useState(false);
  return (
    <Button
      size="sm"
      className="ml-auto"
      variant="ghost"
      disabled={disabled}
      onClick={() => (confirm ? remove() : set(true))}
    >
      {confirm ? "Confirm removal" : "Remove"}
    </Button>
  );
}
