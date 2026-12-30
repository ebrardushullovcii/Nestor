import type { PatchProfileInput } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import type { Dispatch, SetStateAction } from "react";
import type { useProfileFacts } from "./use-profile-answers";
import { STANDING } from "./use-profile-answers";

export function ProfileStandingFacts({
  standing,
  patch,
  newFact,
  fields,
  setNewFact,
}: {
  standing: string[];
  patch: (input: PatchProfileInput) => Promise<boolean>;
  newFact: string;
  fields:
    | NonNullable<ReturnType<typeof useProfileFacts>["overview"]>["fields"]
    | undefined;
  setNewFact: Dispatch<SetStateAction<string>>;
}) {
  return (
    <section aria-label="Standing facts" className="grid gap-4">
      <div className="grid gap-1">
        <h3 className="font-medium">Standing facts</h3>
        <p className="text-(length:--text-small) text-foreground-soft">
          Things true for every application, given to Job Finder as you wrote
          them.
        </p>
      </div>
      {standing.length ? (
        <ul className="grid gap-2">
          {standing.map((fact, index) => (
            <li
              className="flex items-start justify-between gap-3 rounded-(--radius-field) border border-(--surface-panel-border) px-3 py-2"
              key={`${index}:${fact}`}
            >
              <span className="min-w-0 whitespace-pre-wrap break-words text-sm">
                {fact}
              </span>
              <Button
                aria-label={`Remove ${fact}`}
                onClick={() =>
                  void patch({
                    lists: {
                      [STANDING]: standing.filter((_, at) => at !== index),
                    },
                  })
                }
                size="sm"
                variant="ghost"
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const fact = newFact.trim();
          if (!fact || !fields) return;
          setNewFact("");
          void patch({ lists: { [STANDING]: [...standing, fact] } });
        }}
      >
        <Input
          aria-label="Add a standing fact"
          className="min-w-0 flex-1 basis-64"
          maxLength={2000}
          onChange={(event) => setNewFact(event.target.value)}
          placeholder="e.g. I don't need a company laptop."
          value={newFact}
        />
        <Button
          disabled={!newFact.trim() || !fields}
          size="field"
          type="submit"
        >
          Add
        </Button>
      </form>
    </section>
  );
}
