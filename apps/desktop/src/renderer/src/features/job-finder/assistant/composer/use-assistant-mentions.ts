import type { AssistantMentionCandidate } from "@nestor/contracts";
import {
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { isImeComposingEvent } from "../../shared/navigation/job-finder-shortcuts";

import type { useComposerDraft } from "./use-composer-draft";

export function useMentionFields() {
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionCandidates, setMentionCandidates] = useState<
    AssistantMentionCandidate[]
  >([]);
  const [mentionIndex, setMentionIndex] = useState(0);

  return {
    mentionQuery,
    setMentionQuery,
    mentionCandidates,
    setMentionCandidates,
    mentionIndex,
    setMentionIndex,
  };
}
export function useAssistantMentions(
  fields: ReturnType<typeof useMentionFields>,
  composer: ReturnType<typeof useComposerDraft>,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  submit: () => Promise<void>,
) {
  const { text, mentions } = composer.draft;
  const { edit } = composer;
  const {
    mentionQuery,
    setMentionQuery,
    mentionCandidates,
    setMentionCandidates,
    mentionIndex,
    setMentionIndex,
  } = fields;
  // @ mentions
  useEffect(() => {
    if (mentionQuery === null) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      void window.nestor?.assistant
        ?.searchMentions(mentionQuery)
        .then((result) => {
          if (!cancelled) {
            setMentionCandidates(result.candidates.slice(0, 8));
            setMentionIndex(0);
          }
        })
        .catch(() => undefined);
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mentionQuery]);

  const updateMentionQuery = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]{0,40})$/u.exec(before);
    setMentionQuery(match ? (match[1] ?? "") : null);
  };

  const chooseMention = (candidate: AssistantMentionCandidate) => {
    const textarea = textareaRef.current;
    const caret = textarea?.selectionStart ?? text.length;
    const before = text
      .slice(0, caret)
      .replace(/@([^\s@]{0,40})$/u, `@${candidate.label} `);
    const next = `${before}${text.slice(caret)}`;
    edit({
      text: next,
      mentions: mentions.some(
        (entry) => entry.id === candidate.id && entry.kind === candidate.kind,
      )
        ? mentions
        : [
            ...mentions,
            { kind: candidate.kind, id: candidate.id, label: candidate.label },
          ],
    });
    setMentionQuery(null);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(before.length, before.length);
    });
  };

  const onComposerKeyDown = (
    event: ReactKeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (isImeComposingEvent(event.nativeEvent)) return;
    if (mentionQuery !== null && mentionCandidates.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex(
          (index) =>
            (index +
              (event.key === "ArrowDown" ? 1 : -1) +
              mentionCandidates.length) %
            mentionCandidates.length,
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const candidate = mentionCandidates[mentionIndex];
        if (candidate) chooseMention(candidate);
        return;
      }
    }
    if (event.key === "Escape" && mentionQuery !== null) {
      // Escape here closes a mention list, never the browser behind.
      event.preventDefault();
      setMentionQuery(null);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  return {
    mentionQuery,
    mentionCandidates,
    mentionIndex,
    chooseMention,
    updateMentionQuery,
    onComposerKeyDown,
  };
}
