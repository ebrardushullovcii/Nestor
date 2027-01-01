import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { useAssistantConversation } from "./use-assistant-conversation";

/**
 * A transcript scrolled away from its start slides under an opaque top edge
 * that casts a soft shadow, so a message cut there reads as "more above",
 * not as a bubble clipped by a layout bug (a fade left a half-legible ghost
 * line under the header). Set on the element, not in state: it changes on
 * every scroll and needs no render.
 */
function markThreadScrolled(thread: HTMLElement) {
  thread.dataset.scrolled = thread.scrollTop > 2 ? "true" : "false";
}

export function useThreadPosition(messageCount: number) {
  const [atBottom, setAtBottomState] = useState(true);
  // Read synchronously by the scroll and resize handlers below, which run
  // between renders.
  const following = useRef(true);
  const setAtBottom = useCallback((value: boolean) => {
    following.current = value;
    setAtBottomState(value);
  }, []);
  // "New messages" only when something arrived while scrolled up.
  const [hasUnseen, setHasUnseen] = useState(false);
  useEffect(() => {
    if (atBottom) setHasUnseen(false);
  }, [atBottom]);
  const lastSeenCount = useRef(messageCount);
  useEffect(() => {
    if (messageCount > lastSeenCount.current && !atBottom) setHasUnseen(true);
    lastSeenCount.current = messageCount;
  }, [messageCount, atBottom]);
  const threadRef = useRef<HTMLDivElement>(null);

  return { atBottom, following, setAtBottom, hasUnseen, threadRef };
}
export function useAssistantThreadScroll(
  position: ReturnType<typeof useThreadPosition>,
  conversation: ReturnType<typeof useAssistantConversation>,
  running: boolean,
  setMentionQuery: (query: string | null) => void,
) {
  const { atBottom, following, setAtBottom, threadRef } = position;
  const { state, loadOlder } = conversation;
  // Follow new text only while the person is at the bottom.
  const followedHeight = useRef(0);
  // Opening a chat whose latest reply is taller than the thread (a checked
  // openings card) used to land at its bottom: the card's filter and date
  // controls were cut off above and a lone "openings" line was left at the
  // top edge. Until the person scrolls or something new arrives, the
  // "bottom" a chat opens on is the start of that latest message instead.
  const anchorLatestStart = useRef(false);
  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const thread = threadRef.current;
    if (!thread) return;
    followedHeight.current = thread.scrollHeight;
    let top = thread.scrollHeight;
    if (anchorLatestStart.current) {
      const items = thread.querySelectorAll<HTMLElement>(
        "[data-assistant-message]",
      );
      const latest = items[items.length - 1];
      if (latest) {
        const height = latest.getBoundingClientRect().height;
        if (height > thread.clientHeight - 24) {
          top =
            thread.scrollTop +
            latest.getBoundingClientRect().top -
            thread.getBoundingClientRect().top -
            8;
        }
      }
    }
    thread.scrollTo({ top, behavior });
  }, []);
  // A running turn or the person's own scroll ends the open-on-latest-start
  // landing and returns to ordinary bottom following. (Messages arriving
  // for the chat just opened keep it: that is the chat loading.)
  useEffect(() => {
    if (running) anchorLatestStart.current = false;
  }, [running]);
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return undefined;
    const release = () => {
      if (!anchorLatestStart.current) return;
      anchorLatestStart.current = false;
      const gap = thread.scrollHeight - thread.scrollTop - thread.clientHeight;
      setAtBottom(gap < 40);
    };
    const events = ["wheel", "touchstart", "keydown"] as const;
    for (const type of events)
      thread.addEventListener(type, release, { passive: true });
    return () => {
      for (const type of events) thread.removeEventListener(type, release);
    };
  }, [setAtBottom]);
  // The latest also moves without a new message: a card grows (Add shows its
  // Undo and Search row, Compare its openings), the composer grows, or the
  // panel is shown after loading while hidden. Keep following those too.
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread || typeof ResizeObserver === "undefined") return undefined;
    const resized = new ResizeObserver(() => {
      if (following.current) scrollToBottom();
    });
    const watch = () => {
      resized.disconnect();
      resized.observe(thread);
      for (const child of thread.children) resized.observe(child);
    };
    watch();
    const children = new MutationObserver(watch);
    children.observe(thread, { childList: true });
    return () => {
      resized.disconnect();
      children.disconnect();
    };
  }, [scrollToBottom]);
  useLayoutEffect(() => {
    if (atBottom) scrollToBottom();
  }, [
    state.messages,
    state.draftText,
    state.activity,
    state.progress,
    atBottom,
    scrollToBottom,
  ]);
  useLayoutEffect(() => {
    anchorLatestStart.current = true;
    scrollToBottom();
    setAtBottom(true);
    setMentionQuery(null);
    if (threadRef.current) markThreadScrolled(threadRef.current);
  }, [state.conversationId, scrollToBottom]);

  const onScroll = () => {
    const thread = threadRef.current;
    if (!thread) return;
    markThreadScrolled(thread);
    // The open-on-latest-start landing is the chat's resting place, not the
    // person scrolling away from the bottom.
    if (anchorLatestStart.current) return;
    const gap = thread.scrollHeight - thread.scrollTop - thread.clientHeight;
    // Growth above the bottom shifts the scroll by itself (scroll anchoring)
    // before the resize is seen; that is not the person scrolling away.
    if (
      following.current &&
      gap >= 40 &&
      thread.scrollHeight !== followedHeight.current
    ) {
      scrollToBottom();
      return;
    }
    setAtBottom(gap < 40);
    if (thread.scrollTop < 40 && state.hasOlder) void loadOlder();
  };

  return { onScroll, scrollToBottom };
}
