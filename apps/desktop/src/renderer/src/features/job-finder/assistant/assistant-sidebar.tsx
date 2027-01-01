import { useEffect, useRef } from "react";
import {
  describeScreen,
  screenForPathname,
} from "../shared/tools/assistant-context-capture";
import { useAssistant } from "../shared/tools/assistant-provider";
import { useAssistantConversation } from "./conversation/use-assistant-conversation";

import { STARTERS } from "./composer/assistant-starters";
import { useComposerDraft } from "./composer/use-composer-draft";

import {
  AssistantActivityLine,
  useAssistantAnnouncement,
} from "./parts/assistant-activity";
import {
  AssistantChatHeader,
  AssistantChatSearch,
  assistantSidebarKeyDown,
  useChatHistoryMenu,
} from "./assistant-chat-header";
import { AssistantComposer } from "./composer/assistant-composer";
import { AssistantError, AssistantServiceNotice } from "./assistant-notices";
import { AssistantPanelShell } from "./assistant-panel-shell";
import { AssistantThread } from "./conversation/assistant-thread";
import { useAssistantAiStatus } from "./use-assistant-ai-status";
import {
  makeComposerSubmit,
  sendStarter,
  useComposerAttachments,
  useComposerFocus,
  useComposerPrefill,
  useComposerTextarea,
} from "./composer/use-assistant-composer";
import {
  useAssistantMentions,
  useMentionFields,
} from "./composer/use-assistant-mentions";
import {
  useContentWidth,
  useFocusLabel,
  useHeaderBottom,
  useVisibleBrowserTitle,
} from "./use-assistant-page-context";
import {
  useAssistantPanel,
  useReservedAssistantWidth,
} from "./use-assistant-panel";
import { useAssistantPartActions } from "./parts/use-assistant-part-actions";
import {
  useAssistantThreadScroll,
  useThreadPosition,
} from "./conversation/use-assistant-thread-scroll";
import {
  useThreadMatches,
  useThreadSearchFields,
} from "./conversation/use-assistant-thread-search";

/**
 * The one assistant (ADR 0037): a sidebar docked right under the header.
 * The page shrinks to make room and is never covered; a window too narrow
 * for both switches between the page and the chat instead of squeezing.
 */
export function AssistantSidebar() {
  // Without the provider (tests, other modules) there is no sidebar and
  // nothing to measure.
  const assistant = useAssistant();
  if (!assistant) return null;
  return <AssistantSidebarPanel />;
}

function AssistantSidebarPanel() {
  const assistant = useAssistant();
  const { location, showScreen, onOpenRoute } =
    useAssistantNavigation(assistant);
  const headerBottom = useHeaderBottom();
  const browserChip = useVisibleBrowserTitle();
  const contentWidth = useContentWidth();
  const conversation = useAssistantConversation({ onOpenRoute });
  const { state } = conversation;
  const ai = useAssistantAiStatus(state.status, conversation.refreshStatus);
  const composer = useComposerDraft(
    state.conversationId,
    conversation.selection,
  );
  const history = useChatHistoryMenu();
  const mentionFields = useMentionFields();
  const find = useThreadSearchFields();
  const position = useThreadPosition(state.messages.length);
  const drag = useComposerAttachments(composer);
  const textareaRef = useComposerTextarea(composer.draft.text);
  const panel = useAssistantPanel(assistant, contentWidth, () => {
    history.setHistoryOpen(false);
    find.setFindOpen(false);
    find.setFindQuery("");
  });
  const focusLabel = useFocusLabel(
    assistant?.peekFocus,
    panel.showPanel,
    `${location.pathname}${location.search}`,
  );
  const running =
    state.activeTurn !== null ||
    state.activity?.toolName === "generate_resumes";
  const backgroundWatching =
    !running && state.activity?.toolName === "watch_run";

  useReservedAssistantWidth(panel);
  useEffect(() => {
    assistant?.setWorking(running);
  }, [assistant, running]);

  useComposerFocus(assistant, {
    textareaRef,
    historyButtonRef: history.historyButtonRef,
    findRef: find.findRef,
  });
  const submit = makeComposerSubmit(
    composer,
    { assistant, send: conversation.send, needsAiSetup: ai.needsAiSetup },
    () => mentionFields.setMentionQuery(null),
    position.setAtBottom,
  );
  useComposerPrefill(assistant, composer, submit);
  const announcement = useAssistantAnnouncement(running, state);
  const scroll = useAssistantThreadScroll(
    position,
    conversation,
    running,
    mentionFields.setMentionQuery,
  );
  const mentionState = useAssistantMentions(
    mentionFields,
    composer,
    textareaRef,
    submit,
  );
  const findMatches = useThreadMatches(find, state.messages);
  const actions = useAssistantPartActions(conversation, assistant, showScreen);

  if (!assistant || typeof document === "undefined") return null;
  const screen = screenForPathname(location.pathname);
  const starters = STARTERS[screen] ?? STARTERS.home ?? [];
  const viewingArchive =
    state.conversations.find((entry) => entry.id === state.conversationId)
      ?.status === "archived";

  const context = browserChip
    ? `Browser · ${browserChip}`
    : focusLabel
      ? `${describeScreen(screen)} · ${focusLabel}`
      : describeScreen(screen);
  return (
    <AssistantPanelShell
      assistant={assistant}
      panel={panel}
      geometry={{ headerBottom, contentWidth }}
      drag={drag}
      onKeyDown={assistantSidebarKeyDown(
        assistant,
        panel.asideRef,
        history,
        find,
      )}
    >
      <AssistantChatHeader
        assistant={assistant}
        conversation={conversation}
        history={history}
        find={find}
      />
      <AssistantChatSearch fields={find} findMatches={findMatches} />
      <AssistantServiceNotice showScreen={showScreen} state={state} ai={ai} />
      <AssistantThread
        conversation={conversation}
        running={running}
        scroll={scroll}
        position={position}
        actions={actions}
        matchId={findMatches[find.findIndex]}
        starters={starters}
        start={(starter) => sendStarter(composer, submit, starter)}
      />
      <AssistantActivityLine
        state={state}
        running={running}
        backgroundWatching={backgroundWatching}
      />
      <AssistantError
        error={state.error}
        clearError={conversation.clearError}
      />
      <AssistantComposer
        composer={composer}
        mentionState={mentionState}
        textareaRef={textareaRef}
        submit={submit}
        drag={drag}
        context={context}
        mode={{
          needsAiSetup: ai.needsAiSetup,
          viewingArchive,
          running,
          stop: conversation.stop,
        }}
      />
      <span
        aria-atomic="true"
        aria-live="polite"
        className="sr-only"
        role="status"
      >
        {announcement}
      </span>
    </AssistantPanelShell>
  );
}

import { ASSISTANT_NAVIGATION_STATE } from "@nestor/contracts";
import { useLocation, useNavigate } from "react-router-dom";
import { waitForDisplayedDestination } from "./navigation-display";

function useAssistantNavigation(assistant: ReturnType<typeof useAssistant>) {
  const navigate = useNavigate();
  const location = useLocation();
  const displayedLocation = useRef(location);
  displayedLocation.current = location;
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

  const onOpenRoute = async (route: string) => {
    await showScreen(route);
    return waitForDisplayedDestination(
      route,
      () =>
        `${displayedLocation.current.pathname}${displayedLocation.current.search}${displayedLocation.current.hash}`,
    );
  };

  return { location, showScreen, onOpenRoute };
}
