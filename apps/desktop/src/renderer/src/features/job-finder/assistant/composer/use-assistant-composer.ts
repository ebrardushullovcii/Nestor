import type { AssistantEntityRef } from "@nestor/contracts";
import { ASSISTANT_MESSAGE_MAX_CHARS } from "@nestor/contracts";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type RefObject,
} from "react";
import type { useAssistant } from "../../shared/tools/assistant-provider";
import type { useAssistantConversation } from "../conversation/use-assistant-conversation";

import type { useComposerDraft } from "./use-composer-draft";
import {
  emptyDraft,
  hasUnsentWork,
  insertSuggestion,
  mergeMentions,
} from "./use-composer-draft";

export function useComposerTextarea(text: string) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    if (text)
      textarea.style.height = `${Math.min(192, window.innerHeight * 0.25, textarea.scrollHeight)}px`;
  }, [text]);
  return textareaRef;
}
export function useComposerPrefill(
  assistant: ReturnType<typeof useAssistant>,
  composer: ReturnType<typeof useComposerDraft>,
  submit: (value: string, mentions?: AssistantEntityRef[]) => Promise<void>,
) {
  const { active, edit } = composer;
  // An entry point opened the sidebar with a message or a mention.
  useEffect(() => {
    if (!assistant?.prefill) return;
    const prefill = assistant.consumePrefill();
    if (!prefill) return;
    const current = active.current.draft;
    if (
      prefill.text.trim() &&
      hasUnsentWork(current) &&
      (prefill.sendNow ||
        prefill.text.trim() !== current.text.trim() ||
        prefill.mentions.some((ref, index) => {
          const existing = current.mentions[index];
          return existing?.kind !== ref.kind || existing.id !== ref.id;
        }) ||
        current.mentions.length !== prefill.mentions.length)
    ) {
      edit({ suggestion: prefill });
      return;
    }
    if (prefill.sendNow && prefill.text.trim()) {
      void submit(prefill.text, prefill.mentions);
      return;
    }
    edit(insertSuggestion(current, prefill));
  }, [assistant?.prefill]);
}
export function useComposerFocus(
  assistant: ReturnType<typeof useAssistant>,
  refs: {
    textareaRef: RefObject<HTMLTextAreaElement | null>;
    historyButtonRef: RefObject<HTMLButtonElement | null>;
    findRef: RefObject<HTMLInputElement | null>;
  },
) {
  const { textareaRef, historyButtonRef, findRef } = refs;
  // Focus the composer when the sidebar is opened.
  useEffect(() => {
    if (!assistant?.focusRequest) return;
    const frame = requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      const focused = document.activeElement;
      if (
        historyButtonRef.current?.getAttribute("aria-expanded") === "true" ||
        findRef.current ||
        // The person already moved focus inside the sidebar (a header
        // button, the history menu) before this frame: leave it there.
        (focused instanceof HTMLElement &&
          focused !== textarea &&
          textarea?.closest("[data-assistant-sidebar]")?.contains(focused))
      )
        return;
      textarea?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [assistant?.focusRequest]);
}
export function makeComposerSubmit(
  composer: ReturnType<typeof useComposerDraft>,
  session: {
    assistant: ReturnType<typeof useAssistant>;
    send: ReturnType<typeof useAssistantConversation>["send"];
    needsAiSetup: boolean;
  },
  clearMentionQuery: () => void,
  setAtBottom: (value: boolean) => void,
) {
  const { active, edit } = composer;
  const { assistant, send, needsAiSetup } = session;
  const submit = async (
    value = active.current.draft.text,
    extraMentions: AssistantEntityRef[] = [],
  ) => {
    const message = value.trim();
    if (!message || !assistant || needsAiSetup) return;
    // Too long to send: keep the text and say so, instead of losing it.
    if (message.length > ASSISTANT_MESSAGE_MAX_CHARS) return;
    const chat = active.current;
    const submitted = chat.draft;
    if (submitted.attaching) return;
    const allMentions = mergeMentions(submitted.mentions, extraMentions);
    const cleared = edit(emptyDraft(), chat);
    clearMentionQuery();
    setAtBottom(true);
    const sent = await send({
      text: message,
      captureContext: () =>
        assistant.captureContext({
          mentions: allMentions,
          attachments: submitted.attachments,
        }),
    });
    // Restore the whole draft only if the box is still the one we cleared.
    if (!sent && chat.draft === cleared)
      edit({ ...submitted, text: value, mentions: allMentions }, chat);
  };

  return submit;
}
export function useComposerAttachments({
  active,
  edit,
}: ReturnType<typeof useComposerDraft>) {
  const [dragging, setDragging] = useState(false);
  const attach = async (file?: File | null) => {
    const bridge = window.nestor?.assistant;
    if (!bridge) return;
    const chat = active.current;
    edit({ attaching: chat.draft.attaching + 1, attachNote: null }, chat);
    try {
      const result = await bridge.attachFile(file ?? null);
      const added =
        result.attachments.length > 0
          ? result.attachments
          : result.attachment
            ? [result.attachment]
            : [];
      // A dropped file that did not attach says so; a closed picker says
      // nothing.
      edit(
        {
          attachments: [...chat.draft.attachments, ...added].slice(0, 5),
          attachNote:
            result.message ??
            (added.length === 0 && file
              ? "That file could not be attached."
              : null),
        },
        chat,
      );
    } catch {
      edit({ attachNote: "That file could not be attached." }, chat);
    } finally {
      edit({ attaching: chat.draft.attaching - 1 }, chat);
    }
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    const files = [...event.dataTransfer.files].slice(0, 5);
    for (const file of files) void attach(file);
  };

  return { dragging, setDragging, attach, onDrop };
}

export function sendStarter(
  composer: ReturnType<typeof useComposerDraft>,
  submit: (message: string) => Promise<void>,
  starter: string,
) {
  if (hasUnsentWork(composer.active.current.draft)) {
    composer.edit({
      suggestion: { text: starter, mentions: [], sendNow: false },
    });
  } else {
    void submit(starter);
  }
}
