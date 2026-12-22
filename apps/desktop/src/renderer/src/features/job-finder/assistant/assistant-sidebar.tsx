import { waitForDisplayedDestination } from "./navigation-display";
import { ASSISTANT_NARROW_CONTENT_MIN_WIDTH } from "./use-assistant-side-menu-collapse";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleStop,
  Copy,
  Eye,
  History,
  LoaderCircle,
  Paperclip,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type {
  AssistantAttachment,
  AssistantConversation,
  AssistantEntityRef,
  AssistantMentionCandidate,
  AssistantMessage,
} from "@nestor/contracts";
import {
  ASSISTANT_NAVIGATION_STATE,
  ASSISTANT_MESSAGE_MAX_CHARS,
  getAiProviderPreset,
} from "@nestor/contracts";

import { cn } from "@renderer/lib/cn";
import { isImeComposingEvent } from "../lib/job-finder-shortcuts";
import {
  hasOpenJobFinderOverlays,
  useJobFinderOverlayOwnership,
} from "../lib/job-finder-overlay-ownership";
import { describeScreen, screenForPathname } from "./assistant-context-capture";
import {
  AssistantMessageParts,
  type AssistantPartActions,
} from "./assistant-message-parts";
import type { RecommendationDrafts } from "./recommended-sources-card";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import {
  ASSISTANT_SIDEBAR_MAX_WIDTH,
  ASSISTANT_SIDEBAR_MIN_WIDTH,
  type AssistantPrefill,
  useAssistant,
} from "./assistant-provider";
import { useAssistantConversation } from "./use-assistant-conversation";
import {
  AI_PROVIDER_STATE_CHANGED_EVENT,
  useAiConnectionState,
} from "../components/ai-connection-status";
import { formatDateTime } from "@renderer/lib/format-date";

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

/**
 * The one assistant (ADR 0037): a sidebar docked right under the header.
 * The page shrinks to make room and is never covered; a window too narrow
 * for both switches between the page and the chat instead of squeezing.
 */

const NARROW_CONTENT_MIN_WIDTH = ASSISTANT_NARROW_CONTENT_MIN_WIDTH;

const RESEARCH_STARTER =
  "Research job sites for my profile and show current openings I can compare and save";

const STARTERS: Record<string, string[]> = {
  profile: [
    RESEARCH_STARTER,
    "What is weak or missing in my profile?",
    "Tighten my headline for the roles I target",
  ],
  resume_studio: [
    "What would you change to fit this job better?",
    "Make this resume fit on two pages",
  ],
  discovery: [
    RESEARCH_STARTER,
    "Which of these jobs fit me best, and why?",
    "Find remote roles that match my experience",
  ],
  review_queue: [
    "Which shortlisted jobs are ready to apply?",
    "Write the missing resumes for these jobs",
  ],
  applications: [
    "What is blocking my applications?",
    "Which applications need an answer from me?",
  ],
  home: [
    RESEARCH_STARTER,
    "What's blocking my applications? Fix what you can.",
    "Find new jobs that match my profile",
  ],
};

function useHeaderBottom(): number {
  const [bottom, setBottom] = useState(56);
  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>(
      "[data-job-finder-shell-header]",
    );
    if (!header) return undefined;
    const measure = () =>
      setBottom(Math.max(0, Math.round(header.getBoundingClientRect().bottom)));
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(header);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return bottom;
}

/** The visible embedded-browser page, which the next message will refer to. */
function useVisibleBrowserTitle(): string | null {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    const browser = window.nestor?.browser;
    if (!browser) return undefined;
    const read = (state: Awaited<ReturnType<typeof browser.getState>>) => {
      const tab = state.tabs.find((entry) => entry.id === state.activeTabId);
      const visible =
        tab && state.phase !== "closed" && state.presentation !== "minimized";
      let host: string | null = null;
      try {
        host = tab ? new URL(tab.url).host || null : null;
      } catch {
        host = null;
      }
      setTitle(visible ? tab.title || host : null);
    };
    void browser.getState().then(read, () => undefined);
    return browser.onStateChanged((state) => read(state));
  }, []);
  return title;
}

/**
 * The record the next message would mean by "this" (the open job, resume or
 * application), so the header can name it. Screens publish it lazily, so it
 * is re-read after clicks, keys and navigation while the chat is shown.
 */
function useFocusLabel(
  peekFocus: (() => AssistantEntityRef | null) | undefined,
  shown: boolean,
  routeKey: string,
): string | null {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    if (!shown || !peekFocus) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      // After the click's own render, when the screen's getter is current.
      timer = setTimeout(() => setLabel(peekFocus()?.label ?? null), 60);
    };
    read();
    document.addEventListener("pointerup", read, true);
    document.addEventListener("keyup", read, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerup", read, true);
      document.removeEventListener("keyup", read, true);
    };
  }, [peekFocus, shown, routeKey]);
  return shown ? label : null;
}

function useContentWidth(): number {
  const [width, setWidth] = useState(() => {
    if (typeof window === "undefined") return 1440;
    const nav = document.querySelector<HTMLElement>(
      "[data-job-finder-sidebar]",
    );
    const navWidth =
      nav && getComputedStyle(nav).display !== "none"
        ? nav.getBoundingClientRect().width
        : 0;
    return Math.max(0, window.innerWidth - navWidth);
  });
  useLayoutEffect(() => {
    const measure = () => {
      const nav = document.querySelector<HTMLElement>(
        "[data-job-finder-sidebar]",
      );
      const navWidth =
        nav && getComputedStyle(nav).display !== "none"
          ? nav.getBoundingClientRect().width
          : 0;
      setWidth(Math.max(0, window.innerWidth - navWidth));
    };
    measure();
    window.addEventListener("resize", measure);
    const nav = document.querySelector<HTMLElement>(
      "[data-job-finder-sidebar]",
    );
    const observer =
      nav && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    if (nav) observer?.observe(nav);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);
  return width;
}

function Elapsed(props: { since: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(
    0,
    Math.round((now - Date.parse(props.since)) / 1000),
  );
  return <span className="tabular-nums">{seconds}s</span>;
}

/** "Dec 18, 4:02 PM · 6 messages", or "Empty" for a chat never used. */
function describeConversationMeta(conversation: AssistantConversation): string {
  const when = formatDateTime(
    conversation.lastMessageAt ?? conversation.updatedAt,
  );
  const count = conversation.messageCount;
  const size =
    count > 0 ? `${count} ${count === 1 ? "message" : "messages"}` : "Empty";
  return [when, size].filter(Boolean).join(" · ");
}

function HistoryMenu(props: {
  conversations: AssistantConversation[];
  currentId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { onClose, triggerRef } = props;
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: true,
    close: onClose,
  });
  useEffect(() => {
    const menu = menuRef.current;
    (menu?.querySelector<HTMLButtonElement>("button") ?? menu)?.focus();
    const outside = (event: MouseEvent | FocusEvent) => {
      const target = event.target as Node | null;
      if (!menu?.contains(target) && !triggerRef.current?.contains(target))
        onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposingEvent(event) ||
        !isTopmost()
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [onClose, triggerRef, isTopmost]);
  // Unused chats other than the open one are not history: an older
  // build saved one per "New chat" press, listed as "Empty" rows.
  const active = props.conversations.filter(
    (entry) =>
      entry.status === "active" &&
      (entry.messageCount > 0 || entry.id === props.currentId),
  );
  const archived = props.conversations.filter(
    (entry) => entry.status === "archived",
  );
  const row = (conversation: AssistantConversation) => (
    <li className="group flex min-w-0 items-center gap-1" key={conversation.id}>
      <button
        aria-current={conversation.id === props.currentId ? "true" : undefined}
        className={cn(
          "grid min-w-0 flex-1 rounded-(--radius-button) px-2 py-1.5 text-left text-(length:--text-small) outline-none hover:bg-secondary focus-ring",
          conversation.id === props.currentId && "font-semibold",
        )}
        onClick={() => props.onSelect(conversation.id)}
        title={conversation.title}
        type="button"
      >
        <span className="truncate">{conversation.title}</span>
        {/* Two chats can share a title ("New chat"); when and how long
            each one is tells them apart. */}
        <span
          className="truncate text-xs font-normal text-foreground-muted tabular-nums"
          data-assistant-history-meta
        >
          {describeConversationMeta(conversation)}
        </span>
      </button>
      {confirming === conversation.id ? (
        <button
          className="shrink-0 rounded-(--radius-button) px-2 py-1 text-xs text-destructive outline-none hover:bg-secondary focus-ring"
          onClick={() => {
            setConfirming(null);
            props.onDelete(conversation.id);
          }}
          type="button"
        >
          Delete
        </button>
      ) : (
        <button
          aria-label={`Delete ${conversation.title}`}
          className="shrink-0 rounded-(--radius-button) p-1 text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:opacity-100 focus-ring group-hover:opacity-100"
          onClick={() => setConfirming(conversation.id)}
          type="button"
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </li>
  );
  return (
    <div
      className="absolute right-2 top-[calc(100%+4px)] z-30 grid max-h-[60vh] w-80 min-w-0 max-w-[calc(100%_-_1rem)] gap-2 overflow-x-hidden overflow-y-auto rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) p-2 shadow-xl"
      data-assistant-history
      role="dialog"
      aria-label="Chat history"
      ref={menuRef}
      tabIndex={-1}
    >
      {active.length === 0 && archived.length === 0 ? (
        <p className="px-2 py-1 text-(length:--text-small) text-muted-foreground">
          No chats yet.
        </p>
      ) : null}
      {active.length > 0 ? (
        <ul className="grid min-w-0 gap-0.5">{active.map(row)}</ul>
      ) : null}
      {archived.length > 0 ? (
        <div className="grid min-w-0 gap-0.5">
          <span className="px-2 pt-1 text-xs font-medium tracking-wide text-muted-foreground">
            Earlier chats
          </span>
          <ul className="grid min-w-0 gap-0.5">{archived.map(row)}</ul>
        </div>
      ) : null}
    </div>
  );
}

/** The person asked for less motion (system setting or the emulated media). */
function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

interface ComposerDraft {
  text: string;
  suggestion?: AssistantPrefill | null;
  mentions: AssistantEntityRef[];
  attachments: AssistantAttachment[];
  attachNote: string | null;
  attaching: number;
}

function hasUnsentWork(draft: ComposerDraft) {
  return Boolean(
    draft.text.trim() ||
    draft.mentions.length ||
    draft.attachments.length ||
    draft.attaching,
  );
}

function mergeMentions(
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

function insertSuggestion(draft: ComposerDraft, suggestion: AssistantPrefill) {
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

function DraftMentions({
  items,
  onChange,
}: {
  items: AssistantEntityRef[];
  onChange: (next: AssistantEntityRef[]) => void;
}) {
  const grouped = items.length > 3;
  const chips = items.map((mention) => {
    const label = mention.label ?? mention.id;
    return (
      <span
        className={cn(
          "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full bg-(--surface-panel-raised) px-2 py-0.5 text-xs",
          grouped && "w-full justify-between",
        )}
        key={`${mention.kind}_${mention.id}`}
      >
        <span className="truncate" title={label}>
          @{label}
        </span>
        <button
          aria-label={`Remove ${label}`}
          className="focus-ring shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() => onChange(items.filter((entry) => entry !== mention))}
          type="button"
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      </span>
    );
  });
  if (!grouped) return <>{chips}</>;
  return (
    <details className="w-full min-w-0 text-xs" data-draft-mentions>
      <summary className="focus-ring w-fit cursor-pointer rounded-(--radius-small) py-1 font-medium">
        {items.length.toLocaleString()}{" "}
        {items.every((item) => item.kind === "job")
          ? "jobs attached"
          : "mentions"}{" "}
        · Review
      </summary>
      <div className="grid max-h-36 gap-1 overflow-y-auto pr-1">{chips}</div>
    </details>
  );
}

function emptyDraft(): ComposerDraft {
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
function useComposerDraft(conversationId: string | null, selection: number) {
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

export function AssistantSidebar() {
  // Without the provider (tests, other modules) there is no sidebar and
  // nothing to measure.
  const assistant = useAssistant();
  if (!assistant) return null;
  return <AssistantSidebarPanel />;
}

function AssistantSidebarPanel() {
  const assistant = useAssistant();
  const navigate = useNavigate();
  const location = useLocation();
  const displayedLocation = useRef(location);
  displayedLocation.current = location;
  const headerBottom = useHeaderBottom();
  const browserChip = useVisibleBrowserTitle();
  const contentWidth = useContentWidth();
  // Every screen the Assistant opens, whether its reply asked for it or a
  // card button was pressed, is shown, not left under a browser sheet from
  // earlier research. Hide keeps every tab, so the page is one press away.
  const showScreen = async (route: string) => {
    assistant?.setNarrowView("page");
    const browser = window.nestor?.browser;
    const sheet = await browser?.getState().catch(() => null);
    if (sheet && sheet.phase !== "closed" && sheet.presentation !== "minimized")
      await browser?.command({ type: "minimize" }).catch(() => undefined);
    await navigate(route, { state: ASSISTANT_NAVIGATION_STATE });
  };
  const {
    state,
    selection,
    available,
    send,
    stop,
    newChat,
    selectConversation,
    deleteConversation,
    undo,
    resolveProposal,
    answerQuestion,
    loadOlder,
    clearError,
    refreshStatus,
  } = useAssistantConversation({
    onOpenRoute: async (route) => {
      await showScreen(route);
      return waitForDisplayedDestination(
        route,
        () =>
          `${displayedLocation.current.pathname}${displayedLocation.current.search}${displayedLocation.current.hash}`,
      );
    },
  });
  // "No API key yet" is a setup step, not an outage: say what to do and
  // where, and hold Send until the AI can answer.
  //
  // Both reads follow Settings: the status and the provider state were read
  // once at launch, so a provider configured afterwards (or a key the main
  // process loaded late) left this saying "AI isn't set up" while Settings
  // showed the configured provider. They are read again whenever Settings
  // saves AI changes and when the window regains focus.
  useEffect(() => {
    const reread = () => void refreshStatus();
    window.addEventListener(AI_PROVIDER_STATE_CHANGED_EVENT, reread);
    window.addEventListener("focus", reread);
    return () => {
      window.removeEventListener(AI_PROVIDER_STATE_CHANGED_EVENT, reread);
      window.removeEventListener("focus", reread);
    };
  }, [refreshStatus]);
  const aiConnection = useAiConnectionState(state.status);
  const needsAiSetup = Boolean(
    state.status &&
    !state.status.available &&
    !state.status.scripted &&
    aiConnection &&
    !aiConnection.effective.hasApiKey,
  );
  // A provider already chosen in Settings is not "not set up": say which one
  // is selected and that its key could not be used, so this never contradicts
  // Settings.
  const aiSetupNotice =
    aiConnection && aiConnection.effective.source !== "default"
      ? `AI is unavailable right now. ${getAiProviderPreset(aiConnection.effective.providerId).label} is selected, but no API key is available for it.`
      : "AI isn’t set up yet. Choose a provider and add an API key to start chatting.";
  const { draft, active, edit } = useComposerDraft(
    state.conversationId,
    selection,
  );
  const { text, mentions, attachments, attachNote, attaching } = draft;
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionCandidates, setMentionCandidates] = useState<
    AssistantMentionCandidate[]
  >([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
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
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const messageCount = state.messages.length;
  useEffect(() => {
    if (atBottom) setHasUnseen(false);
  }, [atBottom]);
  const lastSeenCount = useRef(messageCount);
  useEffect(() => {
    if (messageCount > lastSeenCount.current && !atBottom) setHasUnseen(true);
    lastSeenCount.current = messageCount;
  }, [messageCount, atBottom]);
  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const threadRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    if (text)
      textarea.style.height = `${Math.min(192, window.innerHeight * 0.25, textarea.scrollHeight)}px`;
  }, [text]);
  const findRef = useRef<HTMLInputElement>(null);

  const open = assistant?.open ?? false;
  const width = assistant?.width ?? 400;
  const narrow = contentWidth - width < NARROW_CONTENT_MIN_WIDTH;
  const showPanel = open && (!narrow || assistant?.narrowView === "chat");
  // Undocking mirrors docking: the panel stays drawn (inert) and slides out
  // over --duration-base while the page takes its width back on the same
  // timing, instead of vanishing and leaving an empty strip.
  const [leaving, setLeaving] = useState(false);
  const [lastShown, setLastShown] = useState(showPanel);
  if (lastShown !== showPanel) {
    setLastShown(showPanel);
    // Reduced motion jumps straight to the end: no frame with the panel
    // still drawn beside the widened page.
    setLeaving(!showPanel && !narrow && !prefersReducedMotion());
  }
  useEffect(() => {
    if (!leaving) return undefined;
    // The animation's end clears it; this is the fallback.
    const timer = window.setTimeout(() => setLeaving(false), 400);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  useEffect(() => {
    if (showPanel) return;
    setHistoryOpen(false);
    setFindOpen(false);
    setFindQuery("");
  }, [showPanel]);
  // Closing the panel from inside it (its ×, Escape) takes the focused
  // control away with it. The page gets the first say: a list whose detail
  // sheet goes away with the docked panel puts focus back on its open row.
  // Otherwise focus goes to the header button that opens the assistant
  // again, never to the page body.
  const asideRef = useRef<HTMLElement>(null);
  const panelShown = useRef(showPanel);
  useLayoutEffect(() => {
    const was = panelShown.current;
    panelShown.current = showPanel;
    if (!was || showPanel) return undefined;
    const focused = document.activeElement;
    const inPanel =
      focused instanceof HTMLElement && asideRef.current?.contains(focused);
    if (inPanel) focused.blur();
    if (!inPanel && focused !== null && focused !== document.body)
      return undefined;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body)
        return;
      document
        .querySelector<HTMLElement>("[data-assistant-toggle]")
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [showPanel]);
  const focusLabel = useFocusLabel(
    assistant?.peekFocus,
    showPanel,
    `${location.pathname}${location.search}`,
  );
  const running =
    state.activeTurn !== null ||
    state.activity?.toolName === "generate_resumes";
  const backgroundWatching =
    !running && state.activity?.toolName === "watch_run";

  // Reserve the sidebar's width so the page (and the browser beside it)
  // shrinks instead of being covered. Before paint, in the same frame the
  // panel appears or goes: after paint, one frame drew the page at full
  // width under the panel and then re-wrapped it (docking read as a snap
  // and a stepped reflow).
  useLayoutEffect(() => {
    const reserved = open && !narrow ? width : 0;
    document.documentElement.style.setProperty(
      "--assistant-sidebar-reserved",
      `${reserved}px`,
    );
    document.documentElement.dataset.assistantSidebar = open
      ? narrow
        ? "narrow"
        : "docked"
      : "closed";
    return () => {
      document.documentElement.style.setProperty(
        "--assistant-sidebar-reserved",
        "0px",
      );
      document.documentElement.dataset.assistantSidebar = "closed";
    };
  }, [open, narrow, width]);

  useEffect(() => {
    assistant?.setWorking(running);
  }, [assistant, running]);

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

  // Screen readers hear status changes, not every token.
  useEffect(() => {
    if (running) setAnnouncement("The assistant is working.");
    else if (state.messages.at(-1)?.role === "assistant")
      setAnnouncement("The assistant replied.");
  }, [running, state.messages]);
  useEffect(() => {
    if (state.stall) setAnnouncement(state.stall);
  }, [state.stall]);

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
    setMentionQuery(null);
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

  // ⌘F searches the thread while focus is in the sidebar.
  const onSidebarKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    // Escape closes the panel when nothing inside it claims the key first:
    // not a mention list or Find (they prevent it), not the history menu or
    // any other open overlay, not a popup opened from inside the panel, and
    // not a key pressed in portalled content (a select's list) that only
    // bubbles here through React.
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !isImeComposingEvent(event.nativeEvent) &&
      !historyOpen &&
      !hasOpenJobFinderOverlays() &&
      event.target instanceof Node &&
      asideRef.current?.contains(event.target) &&
      !asideRef.current.querySelector('[aria-haspopup][aria-expanded="true"]')
    ) {
      event.preventDefault();
      assistant?.setOpen(false);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setHistoryOpen(false);
      setFindOpen(true);
      requestAnimationFrame(() => findRef.current?.focus());
    }
  };
  const findMatches = useMemo(() => {
    const query = findQuery.trim().toLowerCase();
    if (!findOpen || !query) return [] as string[];
    return state.messages
      .filter(
        (message) => !(message.role === "user" && message.origin === "host"),
      )
      .filter((message) =>
        message.parts.some(
          (part) =>
            part.type === "text" && part.text.toLowerCase().includes(query),
        ),
      )
      .map((message) => message.id);
  }, [findOpen, findQuery, state.messages]);
  useEffect(() => {
    const id = findMatches[findIndex];
    if (!id) return;
    document
      .querySelector(`[data-assistant-message="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [findIndex, findMatches]);

  const [recommendationDrafts] = useState<RecommendationDrafts>(
    () => new Map(),
  );
  useEffect(() => {
    const chats = new Set(state.conversations.map((chat) => chat.id));
    for (const [key, draft] of recommendationDrafts) {
      if (
        !chats.has(draft.conversationId) &&
        draft.conversationId !== state.conversationId
      )
        recommendationDrafts.delete(key);
    }
  }, [recommendationDrafts, state.conversations, state.conversationId]);

  const actions: AssistantPartActions = {
    recommendationDrafts,
    onUndo: async (receiptId) =>
      undo(
        receiptId,
        await assistant?.captureContext({ mentions: [], attachments: [] }),
      ),
    onRemoveSite: async (siteId) => {
      const bridge = window.nestor?.jobs;
      if (!bridge) return { status: "unavailable" };
      const result = await bridge.run("remove_site", { id: siteId });
      return result.removed
        ? { status: "removed", undoId: result.undoId }
        : { status: "already_removed" };
    },
    onUndoSiteChange: async (undoId) => {
      const bridge = window.nestor?.jobs;
      if (!bridge) return false;
      const result = await bridge.run("undo_site_change", { undoId });
      return result.changed > 0;
    },
    onReadSites: async (siteIds) => {
      const bridge = window.nestor?.jobs;
      if (!bridge) throw new Error("Could not read Job sites.");
      const checked = await Promise.all(
        siteIds.map((id) => bridge.run("get_site", { id })),
      );
      return new Map(
        checked.flatMap((site) =>
          site ? [[site.id, site.enabled] as const] : [],
        ),
      );
    },
    onResolveProposal: resolveProposal,
    onAnswer: (questionId, answer) => {
      if (!assistant) return;
      return assistant
        .captureContext({ mentions: [], attachments: [] })
        .then((context) => answerQuestion({ questionId, answer, context }));
    },
    onOpenRoute: (route) => void showScreen(route),
  };

  // Resizing from the left edge, within 320–480px.
  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!assistant) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (moveEvent: PointerEvent) => {
      assistant.setWidth(startWidth + (startX - moveEvent.clientX));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!assistant || typeof document === "undefined") return null;
  const screen = screenForPathname(location.pathname);
  const starters = STARTERS[screen] ?? STARTERS.home ?? [];
  const title =
    state.conversations.find((entry) => entry.id === state.conversationId)
      ?.title ?? "Assistant";
  const pending = new Set(state.pendingMessageIds);
  const lastReplyIsOutage =
    state.messages
      .at(-1)
      ?.parts.some(
        (part) => part.type === "notice" && part.kind === "outage",
      ) ?? false;
  const viewingArchive =
    state.conversations.find((entry) => entry.id === state.conversationId)
      ?.status === "archived";

  const panelStyle: CSSProperties = {
    top: headerBottom,
    width: narrow ? contentWidth : width,
    maxWidth: "calc(100vw - var(--job-finder-side-width, 0px))",
  };

  return createPortal(
    <>
      {open && narrow && !showPanel ? (
        <div
          aria-label="Show the page or the chat"
          className="fixed bottom-4 left-4 z-[125] flex overflow-hidden rounded-full border border-(--control-border) bg-(--surface-panel) text-(length:--text-small) shadow-lg"
          data-assistant-narrow-switch
          role="group"
        >
          {(["page", "chat"] as const).map((view) => (
            <button
              aria-pressed={assistant.narrowView === view}
              className={cn(
                "px-3 py-1.5 outline-none focus-ring",
                assistant.narrowView === view
                  ? "bg-(--nav-active-surface) font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              key={view}
              onClick={() => assistant.setNarrowView(view)}
              type="button"
            >
              {view === "page" ? "Page" : "Chat"}
            </button>
          ))}
        </div>
      ) : null}
      <aside
        aria-label="Assistant"
        className={cn(
          "fixed bottom-0 right-0 z-[120] flex flex-col border-l border-(--surface-panel-shell-border) bg-background text-(length:--text-body) leading-5 text-foreground",
          !showPanel && !leaving && "hidden",
          leaving && "pointer-events-none",
        )}
        data-assistant-leaving={leaving ? "" : undefined}
        data-assistant-sidebar
        data-assistant-narrow={narrow ? "true" : "false"}
        inert={leaving}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setLeaving(false);
        }}
        onDragLeave={() => setDragging(false)}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDrop={onDrop}
        onKeyDown={onSidebarKeyDown}
        ref={asideRef}
        style={panelStyle}
      >
        {open && narrow ? (
          <div
            aria-label="Show the page or the chat"
            className="flex w-fit shrink-0 overflow-hidden rounded-full border border-(--control-border) bg-(--surface-panel) text-(length:--text-small) shadow-lg"
            data-assistant-narrow-switch
            role="group"
          >
            {(["page", "chat"] as const).map((view) => (
              <button
                aria-pressed={assistant.narrowView === view}
                className={cn(
                  "px-3 py-1.5 outline-none focus-ring",
                  assistant.narrowView === view
                    ? "bg-(--nav-active-surface) font-semibold text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                key={view}
                onClick={() => assistant.setNarrowView(view)}
                type="button"
              >
                {view === "page" ? "Page" : "Chat"}
              </button>
            ))}
          </div>
        ) : null}
        {!narrow ? (
          <div
            aria-label="Resize the assistant"
            aria-orientation="vertical"
            aria-valuemax={ASSISTANT_SIDEBAR_MAX_WIDTH}
            aria-valuemin={ASSISTANT_SIDEBAR_MIN_WIDTH}
            aria-valuenow={width}
            className="absolute inset-y-0 -left-1.5 z-20 w-3 cursor-col-resize outline-none focus-ring"
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") assistant.setWidth(width + 16);
              if (event.key === "ArrowRight") assistant.setWidth(width - 16);
            }}
            onPointerDown={onResizeStart}
            role="separator"
            tabIndex={0}
          />
        ) : null}
        <header className="relative z-20 flex h-11 shrink-0 items-center gap-1 border-b border-(--surface-panel-shell-border) px-2">
          <div className="grid min-w-0 flex-1 px-1">
            <span className="truncate text-(length:--text-small) font-semibold">
              {title}
            </span>
          </div>
          <button
            aria-label="New chat"
            className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
            onClick={() => {
              setHistoryOpen(false);
              setFindOpen(false);
              setFindQuery("");
              void newChat();
            }}
            title="New chat"
            type="button"
          >
            <Plus aria-hidden="true" className="size-4" />
          </button>
          <button
            aria-expanded={historyOpen}
            aria-label="Chat history"
            className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
            onClick={() => {
              setFindOpen(false);
              setHistoryOpen((value) => !value);
            }}
            ref={historyButtonRef}
            title="Chat history"
            type="button"
          >
            <History aria-hidden="true" className="size-4" />
          </button>
          <button
            aria-label="Search this chat"
            aria-expanded={findOpen}
            className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
            onClick={() => {
              setHistoryOpen(false);
              setFindOpen((value) => !value);
              requestAnimationFrame(() => findRef.current?.focus());
            }}
            title="Search this chat"
            type="button"
          >
            <Search aria-hidden="true" className="size-4" />
          </button>
          <button
            aria-label="Close the assistant"
            className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
            onClick={() => assistant.setOpen(false)}
            title="Close"
            type="button"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
          {historyOpen ? (
            <HistoryMenu
              conversations={state.conversations}
              currentId={state.conversationId}
              onClose={closeHistory}
              triggerRef={historyButtonRef}
              onDelete={(id) => void deleteConversation(id)}
              onSelect={(id) => {
                setHistoryOpen(false);
                setFindQuery("");
                void selectConversation(id);
              }}
            />
          ) : null}
        </header>
        {findOpen ? (
          <div className="flex shrink-0 items-center gap-1 border-b border-(--surface-panel-shell-border) px-2 py-1.5">
            <input
              aria-label="Find in this chat"
              className="min-w-0 flex-1 rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) px-2 py-1 text-(length:--text-small) outline-none focus-ring"
              onChange={(event) => {
                setFindQuery(event.target.value);
                setFindIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && findMatches.length > 0) {
                  event.preventDefault();
                  setFindIndex(
                    (index) =>
                      (index + (event.shiftKey ? -1 : 1) + findMatches.length) %
                      findMatches.length,
                  );
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setFindOpen(false);
                  setFindQuery("");
                }
              }}
              placeholder="Find in this chat"
              ref={findRef}
              value={findQuery}
            />
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {findMatches.length > 0
                ? `${findIndex + 1} of ${findMatches.length}`
                : findQuery
                  ? "0"
                  : ""}
            </span>
          </div>
        ) : null}
        {/* A failed turn already says this as its reply; the banner only
            warns before a message is sent. */}
        {needsAiSetup ? (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-(--surface-panel-shell-border) bg-(--surface-panel) px-3 py-2 text-(length:--text-small) text-foreground"
            data-assistant-needs-ai-setup
            role="status"
          >
            <span className="flex min-w-0 flex-1 items-start gap-2">
              <span
                aria-hidden="true"
                className="flex h-lh shrink-0 items-center"
              >
                <span className="size-1.5 rounded-full bg-(--warning-text)" />
              </span>
              <span className="min-w-0">{aiSetupNotice}</span>
            </span>
            <button
              className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 py-0.5 font-medium text-(--link) transition-colors hover:text-(--link-hover) focus-ring"
              data-assistant-ai-settings
              onClick={() =>
                void showScreen("/job-finder/settings#settings-ai-behavior")
              }
              type="button"
            >
              AI settings
            </button>
          </div>
        ) : state.status && !state.status.available && !lastReplyIsOutage ? (
          <p
            className="shrink-0 border-b border-(--surface-panel-shell-border) px-3 py-2 text-(length:--text-small) text-muted-foreground"
            data-assistant-outage
          >
            {state.status.detail ??
              "The assistant's AI service is not reachable right now."}
          </p>
        ) : null}
        <div
          aria-live="off"
          className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3"
          data-assistant-thread
          onScroll={onScroll}
          ref={threadRef}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none sticky top-0 z-10 -mx-3 h-3 bg-background transition-shadow duration-(--duration-fast)"
            data-assistant-thread-edge
          />
          {!available ? (
            <p className="text-(length:--text-small) text-muted-foreground">
              The assistant is not available in this window.
            </p>
          ) : state.loading ? (
            <p className="flex items-center gap-2 text-(length:--text-small) text-muted-foreground">
              <LoaderCircle
                aria-hidden="true"
                className="size-3.5 animate-spin motion-reduce:animate-none"
              />
              Loading
            </p>
          ) : state.messages.length === 0 && !running ? (
            <div className="grid gap-3" data-assistant-empty>
              <p className="text-muted-foreground">
                Ask about anything in Job Finder, or ask me to do it: change
                your profile, work on a resume, find and shortlist jobs, apply,
                or update your tracking.
              </p>
              <div className="grid gap-1.5" data-assistant-starters>
                {starters.map((starter) => (
                  <button
                    // A field-radius chip: a starter that wraps to two lines
                    // stays a calm box, never a stretched capsule.
                    className="w-full rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) px-3 py-1.5 text-left text-(length:--text-small) outline-none transition-colors duration-(--duration-fast) hover:border-(--control-border-hover) hover:bg-accent focus-ring disabled:cursor-not-allowed disabled:text-foreground-soft disabled:hover:border-(--control-border) disabled:hover:bg-(--surface-panel)"
                    // While the AI service is unreachable (the banner above
                    // says so) a starter could only fail; it comes back
                    // when the service does.
                    disabled={Boolean(state.status && !state.status.available)}
                    key={starter}
                    onClick={() => {
                      if (hasUnsentWork(active.current.draft)) {
                        edit({
                          suggestion: {
                            text: starter,
                            mentions: [],
                            sendNow: false,
                          },
                        });
                      } else {
                        void submit(starter);
                      }
                    }}
                    type="button"
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <ol className="grid gap-4">
              {state.messages.map((message: AssistantMessage) => {
                const highlighted = findMatches[findIndex] === message.id;
                const isUser =
                  message.role === "user" && message.origin !== "host";
                if (message.role === "user" && message.origin === "host")
                  return null;
                return (
                  <li
                    className={cn(
                      "group/message grid gap-1",
                      isUser ? "justify-items-end" : "justify-items-stretch",
                      highlighted &&
                        "rounded-(--radius-field) outline outline-2 outline-ring/60",
                    )}
                    data-assistant-message={message.id}
                    data-assistant-role={message.role}
                    key={message.id}
                  >
                    <div
                      className={cn(
                        "min-w-0",
                        isUser
                          ? "max-w-[88%] rounded-(--radius-panel) rounded-br-(--radius-small) bg-primary/8 px-3 py-2"
                          : "w-full",
                      )}
                    >
                      <AssistantMessageParts
                        actions={actions}
                        message={message}
                      />
                    </div>
                    {!isUser &&
                    message.parts.some((part) => part.type === "text") ? (
                      // A small icon under the reply, at its start; it shows
                      // on hover or focus, so a long thread is not a column of
                      // "Copy" labels.
                      <button
                        aria-label={
                          copiedId === message.id ? "Copied" : "Copy reply"
                        }
                        className={cn(
                          "-ml-1 inline-flex size-6 items-center justify-center justify-self-start rounded-(--radius-small) text-muted-foreground outline-none transition-opacity duration-(--duration-fast) hover:bg-secondary hover:text-foreground focus-ring focus-visible:opacity-100 group-hover/message:opacity-100",
                          copiedId === message.id ? "opacity-100" : "opacity-0",
                        )}
                        data-assistant-copy
                        title={
                          copiedId === message.id ? "Copied" : "Copy reply"
                        }
                        onClick={() => {
                          const text = message.parts
                            .flatMap((part) =>
                              part.type === "text" ? [part.text] : [],
                            )
                            .join("\n\n");
                          void navigator.clipboard
                            ?.writeText(text)
                            .then(() => setCopiedId(message.id))
                            .catch(() => undefined);
                        }}
                        type="button"
                      >
                        {copiedId === message.id ? (
                          <Check aria-hidden="true" className="size-3.5" />
                        ) : (
                          <Copy aria-hidden="true" className="size-3.5" />
                        )}
                      </button>
                    ) : null}
                    {isUser && pending.has(message.id) ? (
                      <span className="text-xs text-muted-foreground">
                        Read at the next step
                      </span>
                    ) : null}
                  </li>
                );
              })}
              {running ? (
                <li className="grid gap-2" data-assistant-live-turn>
                  {state.progress.map((note, index) => (
                    <p
                      className="text-(length:--text-small) italic text-muted-foreground"
                      key={`${note}_${index}`}
                    >
                      {note}
                    </p>
                  ))}
                  {state.draftText ? (
                    <AssistantMarkdown content={state.draftText} />
                  ) : null}
                </li>
              ) : null}
            </ol>
          )}
        </div>
        {!atBottom ? (
          <div
            className="flex shrink-0 justify-center border-t border-(--surface-panel-shell-border)/60 bg-background px-3 py-1.5"
            data-assistant-jump-slot
          >
            <button
              className="flex items-center gap-1 rounded-full border border-(--control-border) bg-(--surface-panel) px-3 py-1 text-xs shadow-sm outline-none hover:bg-secondary focus-ring"
              onClick={() => {
                setAtBottom(true);
                scrollToBottom("smooth");
              }}
              type="button"
            >
              <ArrowDown aria-hidden="true" className="size-3" />
              {hasUnseen ? "New messages" : "Jump to latest"}
            </button>
          </div>
        ) : null}
        {running || backgroundWatching ? (
          <div
            className="flex shrink-0 items-center gap-2 border-t border-(--surface-panel-shell-border) px-3 py-2 text-(length:--text-small) text-muted-foreground"
            data-assistant-activity
            {...(backgroundWatching
              ? { "data-assistant-background-watch": "" }
              : {})}
          >
            <LoaderCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            />
            <span className="min-w-0 flex-1 truncate">
              {state.stall ?? state.activity?.label ?? "Working"}
            </span>
            {state.activeTurn || state.activity ? (
              <Elapsed
                since={state.activity?.startedAt ?? state.activeTurn!.startedAt}
              />
            ) : null}
          </div>
        ) : null}
        {state.error ? (
          <div
            className="flex shrink-0 items-start gap-2 border-t border-(--surface-panel-shell-border) px-3 py-2 text-(length:--text-small)"
            role="alert"
          >
            <span className="min-w-0 flex-1">{state.error}</span>
            <button
              aria-label="Dismiss"
              className="text-muted-foreground hover:text-foreground"
              onClick={clearError}
              type="button"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        ) : null}
        <form
          className={cn(
            // One column the panel's width: a long context chip truncates
            // instead of widening the form and pushing Send off the panel.
            "relative grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] gap-2 border-t border-(--surface-panel-shell-border) p-3",
            dragging && "bg-(--nav-active-surface)",
          )}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {mentionQuery !== null && mentionCandidates.length > 0 ? (
            <ul
              className="absolute bottom-full left-2 right-2 mb-1 grid max-h-64 overflow-y-auto rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel) p-1 shadow-xl"
              data-assistant-mentions
              role="listbox"
            >
              {mentionCandidates.map((candidate, index) => (
                <li key={`${candidate.kind}_${candidate.id}`}>
                  <button
                    aria-selected={index === mentionIndex}
                    className={cn(
                      "grid w-full rounded-(--radius-button) px-2 py-1.5 text-left",
                      index === mentionIndex && "bg-secondary",
                    )}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      chooseMention(candidate);
                    }}
                    role="option"
                    type="button"
                  >
                    <span className="truncate text-(length:--text-small)">
                      {candidate.label}
                    </span>
                    <span className="truncate text-xs tracking-wide text-muted-foreground">
                      {candidate.kind}
                      {candidate.detail ? ` · ${candidate.detail}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {draft.suggestion && (
            <div
              className="grid gap-1.5 rounded-(--radius-field) bg-(--surface-panel-raised) p-2 text-xs"
              data-assistant-suggestion
            >
              <div className="flex items-center gap-2">
                <span className="mr-auto font-medium" role="status">
                  Suggested message
                </span>
                <button
                  type="button"
                  className="focus-ring text-(--link)"
                  onClick={() => {
                    const current = active.current.draft;
                    if (current.suggestion)
                      edit(insertSuggestion(current, current.suggestion));
                    textareaRef.current?.focus();
                  }}
                >
                  Add to draft
                </button>
                <button
                  type="button"
                  className="focus-ring"
                  aria-label="Dismiss suggestion"
                  onClick={() => edit({ suggestion: null })}
                >
                  <X aria-hidden className="size-4" />
                </button>
              </div>
              <p className="max-h-20 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-foreground-soft">
                {draft.suggestion.text}
              </p>
              {draft.suggestion.mentions.length > 0 && (
                <p className="max-h-20 overflow-y-auto wrap-anywhere text-foreground-muted">
                  {draft.suggestion.mentions
                    .map((mention) => `@${mention.label ?? mention.id}`)
                    .join(" · ")}
                </p>
              )}
            </div>
          )}
          {mentions.length > 0 ||
          attachments.length > 0 ||
          attaching ||
          attachNote ? (
            <div className="flex flex-wrap gap-1">
              <DraftMentions
                items={mentions}
                onChange={(next) => edit({ mentions: next })}
              />
              {attachments.map((attachment) => (
                <span
                  className="inline-flex max-w-full items-center gap-1 rounded-full bg-(--surface-panel-raised) px-2 py-0.5 text-xs"
                  key={attachment.documentId}
                >
                  <Paperclip aria-hidden="true" className="size-3" />
                  <span className="truncate">{attachment.fileName}</span>
                  <button
                    aria-label={`Remove ${attachment.fileName}`}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      edit({
                        attachments: attachments.filter(
                          (entry) => entry.documentId !== attachment.documentId,
                        ),
                      })
                    }
                    type="button"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </span>
              ))}
              {attaching || attachNote ? (
                <span className="text-xs text-muted-foreground">
                  {attaching ? "Attaching…" : attachNote}
                </span>
              ) : null}
            </div>
          ) : null}
          <span
            className="inline-flex w-fit min-w-0 max-w-full items-center gap-1 rounded-full border border-(--surface-panel-border) bg-(--surface-panel) px-2 py-0.5 text-xs text-muted-foreground"
            data-assistant-context-chip
            title="What the assistant can see"
          >
            <Eye aria-hidden="true" className="size-3 shrink-0" />
            <span className="sr-only">Looking at: </span>
            <span className="truncate">
              {browserChip
                ? `Browser · ${browserChip}`
                : focusLabel
                  ? `${describeScreen(screen)} · ${focusLabel}`
                  : describeScreen(screen)}
            </span>
          </span>
          <textarea
            aria-label="Message the assistant"
            className="max-h-[min(12rem,25vh)] min-h-[2.5rem] w-full resize-none rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 py-2 text-sm outline-none transition-[border-color,box-shadow] duration-(--duration-fast) placeholder:text-muted-foreground hover:border-(--field-border-hover) focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
            data-assistant-composer
            onChange={(event) => {
              edit({ text: event.target.value });
              updateMentionQuery(
                event.target.value,
                event.target.selectionStart ?? event.target.value.length,
              );
            }}
            onKeyDown={onComposerKeyDown}
            placeholder={
              needsAiSetup
                ? "Add an API key in AI settings to start chatting"
                : viewingArchive
                  ? "This chat is archived. Sending starts a new chat."
                  : running
                    ? "Add to what I'm doing, or ask something else"
                    : "Ask or tell the assistant… (@ to mention)"
            }
            ref={textareaRef}
            rows={1}
            value={text}
          />
          <div className="flex items-center gap-1">
            <button
              aria-label="Attach a file"
              className="rounded-(--radius-button) p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring"
              onClick={() => void attach(null)}
              title="Attach a file (or drop one here)"
              type="button"
            >
              <Paperclip aria-hidden="true" className="size-4" />
            </button>
            <span className="flex-1" />
            {running ? (
              <button
                aria-label="Stop"
                className="inline-flex items-center gap-1.5 rounded-(--radius-button) border border-(--control-border) px-2.5 py-1.5 text-(length:--text-small) font-medium outline-none hover:bg-secondary focus-ring"
                data-assistant-stop
                onClick={() => void stop()}
                type="button"
              >
                <CircleStop aria-hidden="true" className="size-4" />
                Stop
              </button>
            ) : null}
            <button
              aria-label="Send"
              className={cn(
                "inline-flex size-8 items-center justify-center rounded-full outline-none transition-colors duration-(--duration-fast) focus-ring",
                text.trim()
                  ? "bg-primary-fill text-primary-fill-foreground hover:bg-(--primary-fill-hover) disabled:bg-secondary disabled:text-muted-foreground"
                  : "bg-secondary text-muted-foreground",
              )}
              data-assistant-send
              disabled={
                needsAiSetup ||
                attaching > 0 ||
                !text.trim() ||
                text.trim().length > ASSISTANT_MESSAGE_MAX_CHARS
              }
              type="submit"
            >
              <ArrowUp aria-hidden="true" className="size-4" />
            </button>
          </div>
          {text.trim().length > ASSISTANT_MESSAGE_MAX_CHARS ? (
            <p
              className="text-xs text-(--destructive)"
              data-assistant-too-long
              role="status"
            >
              This message is {text.trim().length.toLocaleString()} characters;
              the limit is {ASSISTANT_MESSAGE_MAX_CHARS.toLocaleString()}.
              Shorten it or attach the text as a file.
            </p>
          ) : null}
        </form>
        <span
          aria-atomic="true"
          aria-live="polite"
          className="sr-only"
          role="status"
        >
          {announcement}
        </span>
      </aside>
    </>,
    document.body,
  );
}
