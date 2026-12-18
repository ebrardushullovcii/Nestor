// @vitest-environment jsdom

import {
  ASSISTANT_MESSAGE_MAX_CHARS,
  AssistantConversationSchema,
  AssistantMessageSchema,
  type AssistantActivity,
  type AssistantConversation,
  type AssistantMessage,
  type AssistantSendMessageInput,
} from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssistantProvider, useAssistant } from "./assistant-provider";
import { AssistantSidebar } from "./assistant-sidebar";

const conversation = AssistantConversationSchema.parse({
  id: "conv_1",
  title: "New chat",
  status: "active",
  source: "assistant",
  createdAt: "2026-09-27T10:00:00.000Z",
  updatedAt: "2026-09-27T10:00:00.000Z",
  lastMessageAt: "2026-09-27T10:00:00.000Z",
});

function fakeBridge(
  sendMessage: (input: AssistantSendMessageInput) => Promise<unknown>,
  activity: AssistantActivity | null = null,
  conversations: AssistantConversation[] = [conversation],
) {
  return {
    getStatus: vi.fn(() =>
      Promise.resolve({
        available: true,
        detail: null,
        model: "x",
        scripted: true,
      }),
    ),
    listConversations: vi.fn(() =>
      Promise.resolve({
        conversations,
        currentConversationId: conversations[0]?.id ?? null,
      }),
    ),
    readConversation: vi.fn((input?: { conversationId?: string }) =>
      Promise.resolve({
        conversation:
          conversations.find((item) => item.id === input?.conversationId) ??
          conversation,
        messages: [] as AssistantMessage[],
        hasOlderMessages: false,
        activeTurn: null,
        activity,
        draftText: null,
        plans: [],
        lastSequence: 0,
        pendingMessageIds: [],
      }),
    ),
    replayEvents: vi.fn(() => Promise.resolve({ events: [], lastSequence: 0 })),
    onEvent: vi.fn(() => () => undefined),
    sendMessage: vi.fn(sendMessage),
    selectConversation: vi.fn(() => Promise.resolve()),
    createConversation: vi.fn(() => Promise.resolve(conversation)),
    deleteConversation: vi.fn(() => Promise.resolve()),
    stop: vi.fn(() => Promise.resolve()),
    answerQuestion: vi.fn(),
    resolveProposal: vi.fn(),
    undoChange: vi.fn(),
    searchMentions: vi.fn(() => Promise.resolve([])),
    attachFile: vi.fn(),
  };
}

function Opener() {
  const assistant = useAssistant();
  return (
    <>
      <button onClick={() => assistant?.setOpen(true)} type="button">
        open
      </button>
      <button
        onClick={() =>
          assistant?.openWith({ text: "Check the selected boards." })
        }
        type="button"
      >
        Ask about boards
      </button>
      <button
        type="button"
        onClick={() =>
          assistant?.openWith({
            text: "Compare these jobs",
            mentions: Array.from({ length: 24 }, (_, index) => ({
              kind: "job",
              id: String(index + 1),
              label: "Role " + (index + 1),
            })),
          })
        }
      >
        Compare roles
      </button>
    </>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  // jsdom has no layout scrolling.
  Element.prototype.scrollTo = function scrollTo() {};
  Element.prototype.scrollIntoView = function scrollIntoView() {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { nestor?: unknown }).nestor;
});

async function renderSidebar(bridge: ReturnType<typeof fakeBridge>) {
  (window as unknown as { nestor: unknown }).nestor = {
    assistant: bridge,
  };
  render(
    <MemoryRouter initialEntries={["/job-finder"]}>
      <AssistantProvider>
        <Opener />
        <AssistantSidebar />
      </AssistantProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "open" }));
  await waitFor(() =>
    expect(document.querySelector("[data-assistant-composer]")).not.toBeNull(),
  );
  return document.querySelector(
    "[data-assistant-composer]",
  ) as HTMLTextAreaElement;
}

describe("chat history dismissal", () => {
  it.each([
    { label: "no chats", entries: [] },
    { label: "saved chats", entries: [conversation] },
  ])("closes on Escape and returns focus with $label", async ({ entries }) => {
    await renderSidebar(
      fakeBridge(() => Promise.reject(new Error("unused")), null, entries),
    );
    const opener = screen.getByRole("button", { name: "Chat history" });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByRole("dialog", { name: "Chat history" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Chat history" })).toBeNull(),
    );
    expect(document.activeElement).toBe(opener);
  });

  it("switches between history and chat search without stacking them", async () => {
    await renderSidebar(fakeBridge(() => Promise.reject(new Error("unused"))));
    const history = screen.getByRole("button", { name: "Chat history" });
    fireEvent.click(history);
    await screen.findByRole("dialog", { name: "Chat history" });
    fireEvent.click(screen.getByRole("button", { name: "Search this chat" }));
    expect(screen.queryByRole("dialog", { name: "Chat history" })).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Find in this chat" }),
    ).toBeTruthy();
    fireEvent.click(history);
    expect(
      screen.queryByRole("textbox", { name: "Find in this chat" }),
    ).toBeNull();
    const dialog = screen.getByRole("dialog", { name: "Chat history" });
    fireEvent.keyDown(dialog, { key: "f", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Chat history" })).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Find in this chat" }),
    ).toBeTruthy();
  });

  it("dismisses on an outside click and reopens the assistant without old panels", async () => {
    const composer = await renderSidebar(
      fakeBridge(() => Promise.reject(new Error("unused"))),
    );
    const history = screen.getByRole("button", { name: "Chat history" });
    fireEvent.click(history);
    fireEvent.mouseDown(composer);
    expect(screen.queryByRole("dialog", { name: "Chat history" })).toBeNull();
    fireEvent.click(history);
    fireEvent.click(document.querySelector('[aria-label="New chat"]')!);
    expect(screen.queryByRole("dialog", { name: "Chat history" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Search this chat" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Close the assistant" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "open" }));
    expect(
      screen.queryByRole("textbox", { name: "Find in this chat" }),
    ).toBeNull();
  });
});

describe("closing the assistant from inside it", () => {
  it("hands focus to the header button that opens it again, not the page body", async () => {
    const composer = await renderSidebar(
      fakeBridge(() => Promise.reject(new Error("unused"))),
    );
    // The composer takes focus as the panel opens.
    await waitFor(() => expect(document.activeElement).toBe(composer));
    const toggle = document.createElement("button");
    toggle.setAttribute("data-assistant-toggle", "");
    document.body.append(toggle);
    const close = screen.getByRole("button", { name: "Close the assistant" });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(document.activeElement).toBe(toggle));
    toggle.remove();
  });
});

describe("undocking", () => {
  it("slides the docked panel out (inert) on the docking timing, then hides it", async () => {
    await renderSidebar(fakeBridge(() => Promise.reject(new Error("unused"))));
    const aside = document.querySelector<HTMLElement>(
      "aside[data-assistant-sidebar]",
    )!;
    if (aside.getAttribute("data-assistant-narrow") === "true") return;
    fireEvent.click(
      screen.getByRole("button", { name: "Close the assistant" }),
    );
    // Still drawn while it slides out, and nothing in it takes focus or pointer clicks.
    expect(aside.hasAttribute("data-assistant-leaving")).toBe(true);
    expect(aside.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(aside.className).toMatch(/(^|\s)pointer-events-none(\s|$)/);
    expect(aside.style.maxWidth).toBe(
      "calc(100vw - var(--job-finder-side-width, 0px))",
    );
    expect(aside.hasAttribute("inert")).toBe(true);
    fireEvent.animationEnd(aside);
    expect(aside.hasAttribute("data-assistant-leaving")).toBe(false);
    expect(aside.className).toMatch(/(^|\s)hidden(\s|$)/);
  });
});

function deferBrowserRead() {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const getState = vi.fn(async () => {
    await pending;
    return {
      phase: "open",
      activeTabId: "tab_1",
      tabs: [{ id: "tab_1", title: "Role", url: "https://example.test/job" }],
    };
  });
  Object.assign(window.nestor, { browser: { getState } });
  return {
    getState,
    finish: () => {
      finish();
      return pending;
    },
  };
}

describe("assistant composer keeps what the person wrote", () => {
  it("keeps unsent text when a suggestion or starter arrives and lets the person append it", async () => {
    const bridge = fakeBridge(() =>
      Promise.reject(new Error("Unexpected send")),
    );
    const composer = await renderSidebar(bridge);
    fireEvent.change(composer, { target: { value: "My own question" } });
    const ask = screen.getByRole("button", { name: "Ask about boards" });
    fireEvent.click(ask);
    await screen.findByText("Suggested message");
    expect(composer.value).toBe("My own question");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss suggestion" }));
    const starter = document.querySelector("[data-assistant-starters] button")!;
    fireEvent.click(starter);
    expect(composer.value).toBe("My own question");
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(ask);
    fireEvent.click(
      await screen.findByRole("button", { name: "Add to draft" }),
    );
    expect(composer.value).toBe(
      "My own question\n\nCheck the selected boards.",
    );
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("reviews a group of job references and sends exactly the ones left in the draft", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("offline")));
    const composer = await renderSidebar(bridge);
    await screen.findByText("New chat");
    const compare = screen.getByRole("button", { name: "Compare roles" });
    fireEvent.click(compare);
    fireEvent.click(await screen.findByText("24 jobs attached · Review"));
    fireEvent.click(screen.getByRole("button", { name: "Remove Role 4" }));
    await screen.findByText("23 jobs attached · Review");
    // Reopening a prefill with the same text must not silently undo the removal.
    fireEvent.click(compare);
    await screen.findByText("Suggested message");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss suggestion" }));
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.submit(composer.form!);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledOnce());
    expect(
      bridge.sendMessage.mock.calls[0]?.[0].context?.mentions?.map((m) => m.id),
    ).toEqual(
      Array.from({ length: 24 }, (_, i) => String(i + 1)).filter(
        (id) => id !== "4",
      ),
    );
    await screen.findByText("23 jobs attached · Review");
  });

  it("consumes one draft before browser IPC and leaves subsequent text and files alone", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("offline")));
    const composer = await renderSidebar(bridge);
    await screen.findByText("New chat");
    const browser = deferBrowserRead();
    const first = {
      documentId: "doc_1",
      fileName: "first.pdf",
      kind: "portfolio",
    };
    const next = { ...first, documentId: "doc_2", fileName: "next.pdf" };
    bridge.attachFile
      .mockResolvedValueOnce({ attachments: [first] })
      .mockResolvedValueOnce({ attachments: [next] });
    const attach = screen.getByRole("button", { name: "Attach a file" });
    fireEvent.click(attach);
    await screen.findByText("first.pdf");
    fireEvent.change(composer, { target: { value: "First" } });
    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });
    fireEvent.keyDown(composer, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    expect(browser.getState).not.toHaveBeenCalled();
    act(() => {
      fireEvent.keyDown(composer, { key: "Enter" });
      fireEvent.keyDown(composer, { key: "Enter" });
      fireEvent.submit(composer.form!);
    });
    expect(composer.value).toBe("");
    expect(screen.queryByText("first.pdf")).toBeNull();
    expect(browser.getState).toHaveBeenCalledTimes(1);
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.change(composer, { target: { value: "Next draft" } });
    fireEvent.click(attach);
    await screen.findByText("next.pdf");
    await act(browser.finish);
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
    expect(bridge.sendMessage.mock.calls[0]?.[0]).toMatchObject({
      conversationId: conversation.id,
      text: "First",
      context: { browser: { tabId: "tab_1" }, attachments: [first] },
    });
    expect(composer.value).toBe("Next draft");
    expect(screen.queryByText("first.pdf")).toBeNull();
    expect(screen.getByText("next.pdf")).toBeTruthy();
  });

  it("restores an untouched failed draft with its attachment, even after a slow picker", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("offline")));
    const composer = await renderSidebar(bridge);
    await screen.findByText("New chat");
    let finish!: () => void;
    bridge.attachFile.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              attachments: [{ documentId: "doc", fileName: "file.pdf" }],
            });
        }),
    );
    fireEvent.change(composer, { target: { value: " Read this " } });
    fireEvent.click(screen.getByRole("button", { name: "Attach a file" }));
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(composer.value).toBe(" Read this ");
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    await act(() => {
      finish();
      return Promise.resolve();
    });
    await act(() => {
      fireEvent.keyDown(composer, { key: "Enter" });
      return Promise.resolve();
    });
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
    expect(composer.value).toBe(" Read this ");
    expect(screen.getByText("file.pdf")).toBeTruthy();
  });

  it("does not resurrect a failed draft after the next text was typed and erased", async () => {
    let fail!: () => void;
    const bridge = fakeBridge(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error("offline"));
        }),
    );
    const composer = await renderSidebar(bridge);
    await screen.findByText("New chat");
    fireEvent.change(composer, { target: { value: "First" } });
    await act(() => {
      fireEvent.keyDown(composer, { key: "Enter" });
      return Promise.resolve();
    });
    fireEvent.change(composer, { target: { value: "Second" } });
    fireEvent.change(composer, { target: { value: "" } });
    await act(() => {
      fail();
      return Promise.resolve();
    });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(composer.value).toBe("");
  });

  it.each([true, false])(
    "keeps the original send and its result in the original chat (success %s)",
    async (success) => {
      const second = { ...conversation, id: "other", title: "Other chat" };
      const bridge = fakeBridge(
        () =>
          success
            ? Promise.resolve({
                conversationId: conversation.id,
                message: { id: "sent" },
              })
            : Promise.reject(new Error("offline")),
        null,
        [conversation, second],
      );
      const composer = await renderSidebar(bridge);
      await screen.findByText("New chat");
      const browser = deferBrowserRead();
      fireEvent.change(composer, { target: { value: "Original" } });
      fireEvent.keyDown(composer, { key: "Enter" });
      const select = async (title: string) => {
        fireEvent.click(screen.getByRole("button", { name: "Chat history" }));
        fireEvent.click(
          within(
            screen.getByRole("dialog", { name: "Chat history" }),
          ).getByRole("button", { name: title }),
        );
        await screen.findByText(title);
      };
      await select(second.title);
      fireEvent.change(composer, { target: { value: "Unrelated" } });
      await act(browser.finish);
      expect(bridge.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: conversation.id,
          text: "Original",
        }),
      );
      expect(screen.getByText(second.title)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(composer.value).toBe("Unrelated");
      expect(bridge.readConversation).toHaveBeenCalledTimes(2);
      await select(conversation.title);
      expect(composer.value).toBe(success ? "" : "Original");
    },
  );

  it("shows progress and Stop for a background resume batch after its model turn replied", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("unused")), {
      label: "Writing resumes: 2 of 5 finished",
      toolName: "generate_resumes",
      startedAt: new Date().toISOString(),
    });
    await renderSidebar(bridge);
    // The conversation (and its activity) loads after the composer shows.
    expect(
      await screen.findByText("Writing resumes: 2 of 5 finished"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() =>
      expect(bridge.stop).toHaveBeenCalledWith(conversation.id),
    );
  });
  it("refuses an over-long message without clearing it and states the limit", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("unused")));
    const composer = await renderSidebar(bridge);
    const long = "x".repeat(ASSISTANT_MESSAGE_MAX_CHARS + 1);
    fireEvent.change(composer, { target: { value: long } });
    expect(
      document.querySelector("[data-assistant-too-long]")?.textContent,
    ).toContain("the limit is");
    await act(() => {
      fireEvent.keyDown(composer, { key: "Enter" });
      return Promise.resolve();
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(composer.value).toBe(long);
  });

  it("puts a message back in the box when it could not be sent", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("offline")));
    const composer = await renderSidebar(bridge);
    fireEvent.change(composer, { target: { value: "Find me jobs" } });
    await act(() => {
      fireEvent.keyDown(composer, { key: "Enter" });
      return Promise.resolve();
    });
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalled());
    await waitFor(() => expect(composer.value).toBe("Find me jobs"));
  });

  it("attaches every file picked at once", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("unused")));
    bridge.attachFile = vi.fn(() =>
      Promise.resolve({
        attachment: {
          documentId: "doc_1",
          fileName: "portfolio.pdf",
          kind: "portfolio",
        },
        attachments: [
          { documentId: "doc_1", fileName: "portfolio.pdf", kind: "portfolio" },
          {
            documentId: "doc_2",
            fileName: "transcript.pdf",
            kind: "transcript",
          },
        ],
        message: null,
      }),
    );
    await renderSidebar(bridge);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Attach a file" }));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Remove transcript.pdf" }),
      ).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", { name: "Remove portfolio.pdf" }),
    ).toBeTruthy();
  });
});

it("shrinks the cleared composer and keeps the narrow switch outside the form", async () => {
  vi.stubGlobal("innerWidth", 592);
  const bridge = fakeBridge(() => new Promise(() => undefined));
  const textarea = await renderSidebar(bridge);
  Object.defineProperty(textarea, "scrollHeight", { value: 300 });
  fireEvent.change(textarea, {
    target: { value: "A long request\nwith several lines" },
  });
  expect(textarea.style.height).not.toBe("auto");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(textarea.value).toBe(""));
  expect(textarea.style.height).toBe("auto");
  expect(textarea.className).toContain("25vh");
  const panel = document.querySelector("aside[data-assistant-sidebar]")!;
  expect(panel.className).toContain("bg-background");
  const toggle = panel.querySelector("[data-assistant-narrow-switch]");
  expect(toggle).not.toBeNull();
  expect(toggle!.closest("form")).toBeNull();
  expect(toggle!.className).not.toContain("fixed");
});

describe("screens the Assistant opens", () => {
  const withRoute = AssistantMessageSchema.parse({
    id: "msg_records",
    conversationId: "conv_1",
    role: "assistant",
    origin: "host",
    createdAt: "2026-09-27T10:00:00.000Z",
    parts: [
      {
        type: "records",
        kind: "applications",
        rows: [
          {
            id: "app_1",
            title: "Frontend Engineer",
            route: "/job-finder/applications?jobId=1",
          },
        ],
      },
    ],
  });

  async function renderWithBrowser(presentation: "peek" | "minimized") {
    const bridge = fakeBridge(() => Promise.reject(new Error("unused")));
    bridge.readConversation.mockImplementation(() =>
      Promise.resolve({
        conversation,
        messages: [withRoute],
        hasOlderMessages: false,
        activeTurn: null,
        activity: null,
        draftText: null,
        plans: [],
        lastSequence: 0,
        pendingMessageIds: [],
      }),
    );
    await renderSidebar(bridge);
    const browser = {
      getState: vi.fn(() =>
        Promise.resolve({ phase: "ready", presentation, tabs: [] }),
      ),
      command: vi.fn(() => Promise.resolve()),
    };
    (window as unknown as { nestor: Record<string, unknown> }).nestor.browser =
      browser;
    fireEvent.click(
      await screen.findByRole("button", { name: /Frontend Engineer/ }),
    );
    return browser;
  }

  it("hides a research browser sheet when a card opens a screen, keeping its tabs", async () => {
    const browser = await renderWithBrowser("peek");
    await waitFor(() =>
      expect(browser.command).toHaveBeenCalledWith({ type: "minimize" }),
    );
    expect(browser.command).not.toHaveBeenCalledWith({ type: "close" });
  });

  it("leaves an already hidden browser alone", async () => {
    const browser = await renderWithBrowser("minimized");
    await waitFor(() => expect(browser.getState).toHaveBeenCalled());
    expect(browser.command).not.toHaveBeenCalled();
  });
});

describe("following the latest", () => {
  it("keeps the latest in view when a card grows, until the person scrolls away", async () => {
    let resized: () => void = () => undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const scrolls: number[] = [];
    Element.prototype.scrollTo = function scrollTo(
      this: Element,
      options?: ScrollToOptions | number,
    ) {
      if (
        this.matches("[data-assistant-thread]") &&
        typeof options === "object"
      )
        scrolls.push(options.top ?? -1);
    };
    await renderSidebar(fakeBridge(() => Promise.reject(new Error("unused"))));
    // Opening the sidebar mounts the composer before the first conversation
    // is loaded. Switching to it scrolls to the bottom by design.
    await waitFor(() =>
      expect(document.querySelector("[data-assistant-empty]")).not.toBeNull(),
    );
    const thread = document.querySelector<HTMLElement>(
      "[data-assistant-thread]",
    )!;
    const size = { height: 1000, top: 400 };
    Object.defineProperty(thread, "scrollHeight", {
      get: () => size.height,
    });
    Object.defineProperty(thread, "clientHeight", { value: 600 });
    Object.defineProperty(thread, "scrollTop", {
      get: () => size.top,
      set: (value: number) => (size.top = value),
    });

    // A card below grew by 120px while the person was at the bottom.
    scrolls.length = 0;
    size.height = 1120;
    resized();
    expect(scrolls).toEqual([1120]);

    // Scroll anchoring moved the thread before the resize was seen.
    scrolls.length = 0;
    size.height = 1240;
    size.top = 560;
    fireEvent.scroll(thread);
    expect(scrolls).toEqual([1240]);
    expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();

    // The person scrolls up: growth no longer moves the thread.
    size.top = 200;
    fireEvent.scroll(thread);
    const jump = await screen.findByRole("button", { name: /Jump to latest/ });
    // Rendered outside the scrollable thread so it never overlaps card action buttons.
    expect(jump.closest("[data-assistant-thread]")).toBeNull();
    expect(jump.closest("[data-assistant-jump-slot]")).not.toBeNull();
    scrolls.length = 0;
    size.height = 1400;
    resized();
    expect(scrolls).toEqual([]);
  });

  it("shows live background batch watch progress without locking the composer into active-turn mode", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("unused")));
    bridge.readConversation = vi.fn().mockResolvedValue({
      conversation: {
        id: "c1",
        title: "Bulk hunt",
        status: "active",
        source: "assistant",
        jobId: null,
        createdAt: "2026-12-15T10:00:00.000Z",
        updatedAt: "2026-12-15T10:00:00.000Z",
        lastMessageAt: "2026-12-15T10:00:00.000Z",
        messageCount: 1,
      },
      messages: [
        {
          id: "m1",
          conversationId: "c1",
          clientMessageId: null,
          role: "assistant",
          origin: "host",
          parts: [{ type: "text", text: "Queued 10 applications." }],
          turnId: "t1",
          context: null,
          contextResultSetIds: [],
          migratedFrom: null,
          createdAt: "2026-12-15T10:00:00.000Z",
          updatedAt: null,
        },
      ],
      hasOlderMessages: false,
      activeTurn: null,
      activity: {
        label: "Applying (5/10 settled: 3 sent, 2 ready to send; 5 running)",
        toolName: "watch_run",
        startedAt: "2026-12-15T10:00:00.000Z",
      },
      draftText: null,
      plans: [],
      lastSequence: 2,
      pendingMessageIds: [],
    });
    await renderSidebar(bridge);
    await screen.findByText(
      "Applying (5/10 settled: 3 sent, 2 ready to send; 5 running)",
    );
    expect(
      document.querySelector("[data-assistant-background-watch]"),
    ).not.toBeNull();
    expect(document.querySelector("[data-assistant-stop]")).toBeNull();
  });

  it("clears background watch spinner immediately on activity:null, deduplicates waiting cards, and renders separate inline controls per role", async () => {
    let receive: ((event: unknown) => void) | null = null;
    const bridge = fakeBridge(() => Promise.reject(new Error("unused")));
    bridge.onEvent = vi.fn((listener: (event: unknown) => void) => {
      receive = listener;
      return () => undefined;
    });
    bridge.readConversation = vi.fn().mockResolvedValue({
      conversation,
      messages: [
        AssistantMessageSchema.parse({
          id: "m_batch",
          conversationId: "conv_1",
          role: "assistant",
          origin: "host",
          createdAt: "2026-12-15T16:38:00.000Z",
          parts: [
            {
              type: "question",
              questionId: "q_parloa_1",
              prompt: "Parloa Staff Product Engineer: Apply anyway?",
              options: [
                "Apply anyway (this job)",
                "Always apply to jobs I pick",
                "Skip this job",
              ],
              status: "open",
              answer: null,
              needsYouRequestId: "360",
            },
            {
              type: "question",
              questionId: "q_parloa_dup",
              prompt: "Parloa Staff Product Engineer: Apply anyway?",
              options: [
                "Apply anyway (this job)",
                "Always apply to jobs I pick",
                "Skip this job",
              ],
              status: "open",
              answer: null,
              needsYouRequestId: "360",
            },
            {
              type: "question",
              questionId: "q_aras",
              prompt: "Aras Corporation Senior Software Engineer: Apply anyway?",
              options: [
                "Apply anyway (this job)",
                "Always apply to jobs I pick",
                "Skip this job",
              ],
              status: "open",
              answer: null,
              needsYouRequestId: "361",
            },
          ],
        }),
      ],
      hasOlderMessages: false,
      activeTurn: null,
      activity: {
        label: "Staff Product Engineer at Parloa: running",
        toolName: "watch_run",
        startedAt: "2026-12-15T16:37:00.000Z",
      },
      draftText: null,
      plans: [],
      lastSequence: 5,
      pendingMessageIds: [],
    });

    await renderSidebar(bridge);
    await screen.findByText("Staff Product Engineer at Parloa: running");
    expect(
      document.querySelector("[data-assistant-background-watch]"),
    ).not.toBeNull();

    // Parloa duplicate collapsed; both Parloa and Aras render with their own action controls.
    const cards = document.querySelectorAll("[data-assistant-question]");
    expect(cards).toHaveLength(2);
    expect(
      within(cards[0] as HTMLElement).getByRole("button", {
        name: "Apply anyway (this job)",
      }),
    ).toBeTruthy();
    expect(
      within(cards[1] as HTMLElement).getByRole("button", {
        name: "Apply anyway (this job)",
      }),
    ).toBeTruthy();
    expect(cards[1]?.textContent).toContain("Aras Corporation");

    // Watch settles -> activity clears immediately with zero stuck spinner.
    act(() => {
      receive?.({
        conversationId: "conv_1",
        sequence: 6,
        turnId: null,
        at: "2026-12-15T16:39:00.000Z",
        payload: { type: "activity", activity: null },
      });
    });
    await waitFor(() => {
      expect(
        document.querySelector("[data-assistant-background-watch]"),
      ).toBeNull();
      expect(document.querySelector("[data-assistant-activity]")).toBeNull();
    });
  });

  it("immediately reloads and updates header when selectConversation switches threads externally via IPC", async () => {
    const convA = AssistantConversationSchema.parse({
      id: "conv_a",
      title: "Hide job #1523 (Payhawk) from my jobs...",
      status: "active",
      source: "assistant",
      createdAt: "2026-12-15T16:20:00.000Z",
      updatedAt: "2026-12-15T16:20:00.000Z",
    });
    const convB = AssistantConversationSchema.parse({
      id: "conv_b",
      title: "Research fresh remote job sites",
      status: "active",
      source: "assistant",
      createdAt: "2026-12-15T16:25:00.000Z",
      updatedAt: "2026-12-15T16:25:00.000Z",
    });
    let receive: ((event: unknown) => void) | null = null;
    const bridge = fakeBridge(
      () => Promise.reject(new Error("unused")),
      null,
      [convA],
    );
    bridge.onEvent = vi.fn((listener: (event: unknown) => void) => {
      receive = listener;
      return () => undefined;
    });
    bridge.readConversation = vi.fn((input?: { conversationId?: string }) => {
      const conversationId = input?.conversationId ?? "conv_a";
      return Promise.resolve({
        conversation: conversationId === "conv_b" ? convB : convA,
        messages: [
          AssistantMessageSchema.parse({
            id: `msg_${conversationId}`,
            conversationId,
            role: "assistant",
            origin: "host",
            createdAt: "2026-12-15T16:25:01.000Z",
            parts: [
              {
                type: "text",
                text:
                  conversationId === "conv_b"
                    ? "Recommended 2 active direct ATS feeds."
                    : "Undid hiding Payhawk.",
              },
            ],
          }),
        ],
        hasOlderMessages: false,
        activeTurn: null,
        activity: null,
        draftText: null,
        plans: [],
        lastSequence: 1,
        pendingMessageIds: [],
      });
    });

    await renderSidebar(bridge);
    await screen.findByText("Hide job #1523 (Payhawk) from my jobs...");
    await screen.findByText("Undid hiding Payhawk.");

    // Programmatic selectConversation("conv_b") emits sequence:0 conversation_updated.
    act(() => {
      receive?.({
        conversationId: "conv_b",
        sequence: 0,
        turnId: null,
        at: "2026-12-15T16:25:02.000Z",
        payload: { type: "conversation_updated", conversation: convB },
      });
    });

    await screen.findByText("Research fresh remote job sites");
    await screen.findByText("Recommended 2 active direct ATS feeds.");
    expect(
      screen.queryByText("Hide job #1523 (Payhawk) from my jobs..."),
    ).toBeNull();
  });

  it("stacks the chat history menu and its header above the thread's sticky top edge", async () => {
    const bridge = fakeBridge(() => Promise.reject(new Error("unused")));
    await renderSidebar(bridge);

    fireEvent.click(screen.getByRole("button", { name: "Chat history" }));
    const historyMenu = await screen.findByRole("dialog", {
      name: "Chat history",
    });
    const header = historyMenu.closest("header");
    const threadEdge = document.querySelector("[data-assistant-thread-edge]");

    expect(header).not.toBeNull();
    expect(threadEdge).not.toBeNull();
    expect(header?.className).toContain("z-20");
    expect(historyMenu.className).toContain("z-30");
    expect(threadEdge?.className).toContain("z-10");
  });
});
