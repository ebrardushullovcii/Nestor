import type {
  AssistantAttachment,
  AssistantEntityRef,
} from "@nestor/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { type AssistantPrefill } from "../../shared/tools/assistant-provider";

interface ComposerDraft {
  text: string;
  suggestion?: AssistantPrefill | null;
  mentions: AssistantEntityRef[];
  attachments: AssistantAttachment[];
  attachNote: string | null;
  attaching: number;
}

export function hasUnsentWork(draft: ComposerDraft) {
  return Boolean(
    draft.text.trim() ||
    draft.mentions.length ||
    draft.attachments.length ||
    draft.attaching,
  );
}

export function mergeMentions(
  first: AssistantEntityRef[],
  more: AssistantEntityRef[],
) {
  const seen = new Set<string>();
  return [...first, ...more].filter(({ kind, id }) => {
    const key = kind + "_" + id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function insertSuggestion(
  draft: ComposerDraft,
  suggestion: AssistantPrefill,
) {
  const text =
    suggestion.text && draft.text.trim() !== suggestion.text.trim()
      ? [draft.text.trimEnd(), suggestion.text].filter(Boolean).join("\n\n")
      : draft.text;
  return {
    text,
    suggestion: null,
    mentions: mergeMentions(draft.mentions, suggestion.mentions),
  };
}

export function emptyDraft(): ComposerDraft {
  return {
    text: "",
    mentions: [],
    attachments: [],
    attachNote: null,
    attaching: 0,
  };
}

/** Each chat keeps its unsent edits. A late file picker or failed send
 * updates only its own chat, even while another one's composer is visible. */
export function useComposerDraft(
  conversationId: string | null,
  selection: number,
) {
  const [draft, setDraft] = useState(emptyDraft);
  const active = useRef({ id: conversationId, selection, draft });
  const saved = useRef(new Map<string, typeof active.current>());
  useLayoutEffect(() => {
    const previous = active.current;
    if (previous.id === conversationId) return;
    if (previous.selection === selection) {
      // Startup and sending from an archive can assign an id while the
      // person is already typing their next message.
      if (previous.id) saved.current.delete(previous.id);
      previous.id = conversationId;
      return;
    }
    if (previous.id) saved.current.set(previous.id, previous);
    active.current = (conversationId && saved.current.get(conversationId)) || {
      id: conversationId,
      selection,
      draft: emptyDraft(),
    };
    active.current.selection = selection;
    setDraft(active.current.draft);
  }, [conversationId, selection]);
  const edit = (patch: Partial<ComposerDraft>, chat = active.current) => {
    // Publish synchronously too: two submit events can share one render.
    chat.draft = { ...chat.draft, ...patch };
    if (chat === active.current) setDraft(chat.draft);
    return chat.draft;
  };
  return { draft, active, edit };
}
