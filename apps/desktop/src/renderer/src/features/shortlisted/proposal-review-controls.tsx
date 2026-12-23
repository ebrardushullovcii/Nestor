import { Check, MessageSquareText, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

/**
 * Which proposed assumptions on Shortlisted › Changes the person marked as
 * kept. Purely a review aid: it never approves, blocks or changes the draft,
 * and works the same in every mode. Stored per draft in localStorage, each
 * item with a fingerprint of its current text, so a new draft or a rewrite
 * of that item shows it unreviewed again.
 */
const STORAGE_PREFIX = "nestor.shortlisted.kept-assumptions.v1:";

type KeptMap = Record<string, string>;

function readKept(draftId: string): KeptMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + draftId);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const kept: KeptMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") kept[key] = value;
    }
    return kept;
  } catch {
    return {};
  }
}

function writeKept(draftId: string, kept: KeptMap) {
  try {
    const key = STORAGE_PREFIX + draftId;
    if (Object.keys(kept).length) {
      window.localStorage.setItem(key, JSON.stringify(kept));
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Storage full or unavailable: the marks still hold for this session.
  }
}

export function proposalFingerprint(group: {
  assumption: string | null;
  items: readonly { fieldId: string; text: string }[];
}): string {
  return JSON.stringify([
    group.assumption ?? "",
    ...group.items.map((item) => [item.fieldId, item.text]),
  ]);
}

export function useKeptProposals(draftId: string) {
  const [state, setState] = useState(() => ({
    draftId,
    kept: readKept(draftId),
  }));
  // Switching drafts reads that draft's marks.
  const kept = state.draftId === draftId ? state.kept : readKept(draftId);
  useEffect(() => {
    if (state.draftId !== draftId) setState({ draftId, kept: readKept(draftId) });
  }, [draftId, state.draftId]);
  const isKept = useCallback(
    (groupKey: string, fingerprint: string) => kept[groupKey] === fingerprint,
    [kept],
  );
  const setKept = useCallback(
    (groupKey: string, fingerprint: string, value: boolean) => {
      setState((previous) => {
        const base =
          previous.draftId === draftId ? previous.kept : readKept(draftId);
        const next = { ...base };
        if (value) next[groupKey] = fingerprint;
        else delete next[groupKey];
        writeKept(draftId, next);
        return { draftId, kept: next };
      });
    },
    [draftId],
  );
  return { isKept, setKept };
}

/** Keep / Remove / Revise for one proposed assumption card. */
export function ProposalCardActions(props: {
  labels: readonly string[];
  kept: boolean;
  disabled: boolean;
  regenerating: boolean;
  onToggleKept: () => void;
  /** Single proposed skill: drop it in one click. */
  remove?: { onRemove: () => void; disabled: boolean; title: string } | null;
  onRegenerateWithNote: (
    note: string,
  ) => Promise<boolean | void> | boolean | void;
}) {
  const [revising, setRevising] = useState(false);
  const [prompt, setPrompt] = useState("");
  const subject = props.labels.join(", ");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || props.disabled || props.regenerating) return;
    void Promise.resolve(
      props.onRegenerateWithNote(`Regarding ${subject}: ${trimmed}`),
    ).then((ok) => {
      if (ok !== false) {
        setPrompt("");
        setRevising(false);
      }
    });
  };
  const cancel = () => {
    setPrompt("");
    setRevising(false);
  };
  return (
    <>
      {/* Right-aligned beside the item's fields; a wrapped row keeps them at
          the end so Keep never lands under a field label. */}
      <div
        className="ml-auto flex flex-wrap items-center gap-1"
        data-proposal-actions
      >
        <Button
          aria-label={props.kept ? `Undo keep for ${subject}` : `Keep ${subject}`}
          aria-pressed={props.kept}
          data-keep-proposal
          onClick={props.onToggleKept}
          size="xs"
          type="button"
          variant={props.kept ? "ghost" : "outline"}
        >
          {props.kept ? <RotateCcw aria-hidden /> : <Check aria-hidden />}
          {props.kept ? "Undo" : "Keep"}
        </Button>
        {props.remove ? (
          <Button
            aria-label={`Remove ${subject}`}
            data-remove-proposal
            disabled={props.remove.disabled}
            onClick={props.remove.onRemove}
            size="xs"
            title={props.remove.title}
            type="button"
            variant="ghost"
          >
            <X aria-hidden />
            Remove
          </Button>
        ) : null}
        {!props.disabled ? (
          <Button
            aria-expanded={revising}
            aria-label={`Revise ${subject}`}
            data-revise-proposal
            onClick={() => setRevising((open) => !open)}
            size="xs"
            type="button"
            variant="ghost"
          >
            <MessageSquareText aria-hidden />
            Revise
          </Button>
        ) : null}
      </div>
      {revising && !props.disabled ? (
        <form
          className="flex basis-full flex-wrap items-center gap-1"
          data-revise-proposal-form
          data-unsaved-text={prompt.trim() ? "edited" : undefined}
          onSubmit={submit}
        >
          <Input
            aria-label={`What should change in ${subject}`}
            autoFocus
            className="min-w-40 flex-1"
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancel();
              }
            }}
            placeholder={`e.g. "mostly fine, just don't mention C++"`}
            size="toolbar"
            value={prompt}
          />
          {/* The named 32px toolbar box, as tall as the field beside them. */}
          <Button
            disabled={!prompt.trim() || props.regenerating}
            size="toolbar"
            type="submit"
          >
            {props.regenerating ? "Regenerating…" : "Regenerate"}
          </Button>
          <Button
            onClick={cancel}
            size="toolbar"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        </form>
      ) : null}
    </>
  );
}
