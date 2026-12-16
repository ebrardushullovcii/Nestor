import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  NO_TOOL_CALL_REMINDER,
  runAgentLoop,
  type AgentLoopMessage,
  type AgentLoopTurnEvent,
  type AgentLoopModel,
  type AgentLoopTool,
  type AgentLoopToolCall,
} from "./agent-loop";

function call(
  name: string,
  args: Record<string, unknown> = {},
  id = `call_${name}`,
): AgentLoopToolCall {
  return {
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function scripted(
  turns: AgentLoopToolCall[][],
): AgentLoopModel & { calls: number } {
  const model = {
    calls: 0,
    chatWithTools: () => {
      const turn = turns[Math.min(model.calls, turns.length - 1)] ?? [];
      model.calls += 1;
      return Promise.resolve({
        content: "",
        toolCalls: turn.map((entry, index) => ({
          ...entry,
          id: `${entry.id}_${model.calls}_${index}`,
        })),
      });
    },
  };
  return model;
}

function tool(
  name: string,
  execute: AgentLoopTool["execute"],
  options: Pick<AgentLoopTool, "failureKind" | "describeError"> = {},
): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name,
        description: name,
        parameters: { type: "object", properties: {} },
      },
    },
    execute,
    ...options,
  };
}

const finishTool = tool("finish", (raw) => {
  const args = JSON.parse(raw || "{}") as {
    reason?: string;
    stuck?: boolean;
    needsPerson?: boolean;
  };
  return Promise.resolve({
    kind: "finish",
    finish: {
      reason: args.reason ?? "done",
      stuck: args.stuck === true,
      needsPerson: args.needsPerson === true,
      data: args,
    },
  });
});

const opening: AgentLoopMessage[] = [
  { role: "system", content: "system" },
  { role: "user", content: "goal" },
];

describe("runAgentLoop", () => {
  test("private continuation survives two tool turns without entering the returned transcript or activity", async () => {
    const notes: string[] = [];
    let turn = 0;
    const result = await runAgentLoop({
      messages: opening,
      model: {
        chatWithTools: (messages) => {
          const assistants = messages.filter(
            (message) => message.role === "assistant",
          );
          expect(
            assistants.map((message) => message.continuation?.text),
          ).toEqual(
            Array.from(
              { length: turn },
              (_, index) => `synthetic private ${index + 1}`,
            ),
          );
          turn += 1;
          return Promise.resolve({
            continuation: {
              kind: "reasoning_content" as const,
              route: "bound-route",
              text: `synthetic private ${turn}`,
            },
            toolCalls: [call(turn <= 2 ? "look" : "finish")],
          });
        },
      },
      tools: [
        tool("look", () =>
          Promise.resolve({ kind: "ok", content: "page", progress: true }),
        ),
        finishTool,
      ],
      subjectLabel: "synthetic page",
      onStep: ({ note }) => {
        notes.push(note);
      },
    });
    expect(turn).toBe(3);
    expect(result.ending).toBe("finished");
    expect(JSON.stringify({ result, notes })).not.toContain(
      "synthetic private",
    );
    expect(result.messages.some((message) => "continuation" in message)).toBe(
      false,
    );
  });

  test("the model's finish reason is the run's reason, word for word", async () => {
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([
        [
          call("finish", {
            reason: "Every posting opens a sign-in page first",
            needsPerson: true,
          }),
        ],
      ]),
      tools: [finishTool],
      subjectLabel: "the careers site",
    });
    expect(result.ending).toBe("finished");
    expect(result.reason).toBe("Every posting opens a sign-in page first.");
    expect(result.finish?.needsPerson).toBe(true);
    expect(result.steps).toBe(1);
  });

  test("waiting preserves action history until the model finishes", async () => {
    const wait = {
      ...tool("wait", () =>
        Promise.resolve({ kind: "ok", content: "Page still settling" }),
      ),
      isWait: true,
    };
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([
        ...Array.from({ length: 40 }, () => [call("wait")]),
        [call("finish", { reason: "Ready" })],
      ]),
      tools: [wait, finishTool],
      subjectLabel: "the site",
    });
    expect(result.ending).toBe("finished");
    expect(result.turnNotes.some((note) => note.includes("Stall check"))).toBe(
      false,
    );
  });

  test("progress is reported without deciding when the run ends", async () => {
    let calls = 0;
    const work = tool("work", () => {
      calls += 1;
      return Promise.resolve({
        kind: "ok",
        content: "did something",
        progress: calls % 2 === 0,
      });
    });
    const turns: AgentLoopToolCall[][] = Array.from({ length: 12 }, () => [
      call("work"),
    ]);
    turns.push([call("finish", { reason: "Done" })]);
    const result = await runAgentLoop({
      messages: opening,
      model: scripted(turns),
      tools: [work, finishTool],
      subjectLabel: "the site",
    });
    expect(result.ending).toBe("finished");
    expect(result.progressSteps).toBe(6);
  });

  test("a browser failure is handed back as a fact and the run carries on", async () => {
    let attempts = 0;
    const flaky = tool(
      "press",
      () => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(
            new Error(
              "The page moved to a new address while Job Finder was reading it.",
            ),
          );
        }
        return Promise.resolve({
          kind: "ok",
          content: "pressed",
          progress: true,
        });
      },
      {
        failureKind: "browser",
        describeError: (error) =>
          error instanceof Error
            ? error.message
            : "The browser did not respond.",
      },
    );
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([
        [call("press")],
        [call("press")],
        [call("finish", { reason: "Done" })],
      ]),
      tools: [flaky, finishTool],
      subjectLabel: "the site",
    });
    expect(result.ending).toBe("finished");
    const failureNote = result.messages.find(
      (message) =>
        message.role === "tool" &&
        message.content.startsWith("That step did not complete"),
    );
    expect(failureNote?.content).toContain("moved to a new address");
    expect(result.turnNotes.join("\n")).toContain("browser failure");
  });

  test.each([false, true])(
    "more than 240 unchanged or failed steps continue until the model finishes (browser failure=%s)",
    async (fails) => {
      const action = tool(
        "look",
        () =>
          fails
            ? Promise.reject(new Error("Synthetic browser error"))
            : Promise.resolve({ kind: "ok", content: "same page" }),
        {
          failureKind: "browser",
          describeError: () => "Synthetic browser error",
        },
      );
      const model = scripted([
        ...Array.from({ length: 260 }, () => [call("look")]),
        [call("finish", { reason: "Model chose to finish" })],
      ]);
      const result = await runAgentLoop({
        messages: opening,
        model,
        tools: [action, finishTool],
        subjectLabel: "the site",
      });
      expect(result.ending).toBe("finished");
      expect(result.steps).toBe(261);
      expect(
        result.messages.filter((message) => message.role === "tool"),
      ).toHaveLength(261);
      expect(result.reason).toBe("Model chose to finish.");
      expect(
        result.messages.some((message) =>
          message.content.includes("Stall check"),
        ),
      ).toBe(false);
    },
  );

  test("Stop ends unchanged work after the former no-progress limit", async () => {
    const controller = new AbortController();
    let calls = 0;
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([[call("look")]]),
      tools: [
        tool("look", () => {
          if (++calls === 260) controller.abort();
          return Promise.resolve({ kind: "ok", content: "same page" });
        }),
      ],
      subjectLabel: "the site",
      signal: controller.signal,
    });
    expect(result.ending).toBe("aborted");
    expect(calls).toBe(260);
  });
  test("a safety stop ends the run with the host's reason", async () => {
    const guard = tool("press", () =>
      Promise.resolve({
        kind: "stop",
        reason: "The page tried to send the application on its own.",
      }),
    );
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([[call("press")]]),
      tools: [guard, finishTool],
      subjectLabel: "the site",
    });
    expect(result.ending).toBe("stopped");
    expect(result.stop?.reason).toContain("send the application");
  });

  test("a domain tool failure is not counted as a dead browser or exposed", async () => {
    const broken = tool("save", () =>
      Promise.reject(new Error("database password was visible in a stack")),
    );
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([
        [call("save")],
        [call("finish", { reason: "Could not save this result" })],
      ]),
      tools: [broken, finishTool],
      subjectLabel: "the site",
    });

    expect(result.ending).toBe("finished");
    expect(JSON.stringify(result)).not.toContain("database password");
    expect(result.turnNotes.join("\n")).toContain("tool failure");
  });

  test("retries one unanswered model turn without replaying any tool", async () => {
    let calls = 0;
    let toolCalls = 0;
    const countedFinish = tool("finish", () => {
      toolCalls += 1;
      return Promise.resolve({
        kind: "finish",
        finish: {
          reason: "Recovered",
          stuck: false,
          needsPerson: false,
          data: {},
        },
      });
    });
    const result = await runAgentLoop({
      messages: opening,
      model: {
        chatWithTools: () => {
          calls += 1;
          return calls === 1
            ? new Promise(() => undefined)
            : Promise.resolve({
                toolCalls: [call("finish", { reason: "Recovered" })],
              });
        },
      },
      tools: [countedFinish],
      subjectLabel: "the site",
      ceilings: { modelIdleTimeoutMs: 10 },
    });

    expect(result.ending).toBe("finished");
    expect(calls).toBe(2);
    expect(toolCalls).toBe(1);
    expect(result.turnNotes.join("\n")).toContain(
      "waiting for the AI provider; reconnecting the silent connection",
    );
  });

  test.each([
    { name: "auth failure", errorName: "ModelRequestHttpError", status: 401 },
    {
      name: "validation failure",
      errorName: "ModelRequestHttpError",
      status: 400,
    },
    { name: "untyped server error", errorName: "Error", status: 503 },
  ])("does not retry $name", async ({ errorName, status }) => {
    let calls = 0;
    const error = Object.assign(new Error("Provider request failed"), {
      name: errorName,
      status,
    });

    await expect(
      runAgentLoop({
        messages: opening,
        model: {
          chatWithTools: () => {
            calls += 1;
            return Promise.reject(error);
          },
        },
        tools: [finishTool],
        subjectLabel: "the site",
        ceilings: {},
      }),
    ).rejects.toBe(error);
    expect(calls).toBe(1);
  });

  test("a person stopping an unanswered turn never triggers its retry", async () => {
    const controller = new AbortController();
    let calls = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const resultPromise = runAgentLoop({
      messages: opening,
      model: {
        chatWithTools: () => {
          calls += 1;
          markStarted();
          return new Promise(() => undefined);
        },
      },
      tools: [finishTool],
      subjectLabel: "the site",
      ceilings: {},
      signal: controller.signal,
    });
    await started;
    controller.abort();

    const result = await resultPromise;
    expect(result.ending).toBe("aborted");
    expect(calls).toBe(1);
  });

  test("a long conversation is trimmed in the middle and the opening survives", async () => {
    const chatty = tool("look", () =>
      Promise.resolve({
        kind: "ok",
        content: "x".repeat(5_000),
        progress: true,
      }),
    );
    const turns: AgentLoopToolCall[][] = Array.from({ length: 40 }, () => [
      call("look"),
    ]);
    turns.push([call("finish", { reason: "Done" })]);
    const result = await runAgentLoop({
      messages: opening,
      model: scripted(turns),
      tools: [chatty, finishTool],
      subjectLabel: "the site",
      compactionMaxChars: 60_000,
      staleToolResultChars: null,
    });
    expect(result.ending).toBe("finished");
    expect(result.messages[0]).toEqual(opening[0]);
    expect(result.messages[1]).toEqual(opening[1]);
    const trimmed = result.messages.find(
      (message) =>
        message.role === "user" &&
        message.content.startsWith("Earlier turns were trimmed"),
    );
    expect(trimmed).toBeDefined();
    expect(result.messages.length).toBeLessThan(40);
  });

  test("old tool answers are cut to their opening lines and the recent ones stay whole", async () => {
    let looks = 0;
    const look = tool("look", () => {
      looks += 1;
      return Promise.resolve({
        kind: "ok",
        content: `Page ${looks}\n${"x".repeat(3_000)}`,
        progress: true,
      });
    });
    const turns: AgentLoopToolCall[][] = Array.from({ length: 8 }, () => [
      call("look"),
    ]);
    turns.push([call("finish", { reason: "Done" })]);
    const result = await runAgentLoop({
      messages: opening,
      model: scripted(turns),
      tools: [look, finishTool],
      subjectLabel: "the site",
    });
    const answers = result.messages.filter(
      (message) =>
        message.role === "tool" && message.content.startsWith("Page"),
    );
    expect(answers).toHaveLength(8);
    const [oldest] = answers;
    expect(oldest?.content.startsWith("Page 1")).toBe(true);
    expect(oldest?.content).toContain("Older answer shortened");
    expect(oldest?.content.length).toBeLessThan(900);
    for (const recent of answers.slice(-4)) {
      expect(recent.content.length).toBeGreaterThan(3_000);
    }
  });

  test.each([4, 1])(
    "a host can keep fewer recent tool answers whole (batch=%s)",
    async (batchSize) => {
      let looks = 0;
      const look = tool("look", () => {
        looks += 1;
        return Promise.resolve({
          kind: "ok",
          content: `Page ${looks}\n${"x".repeat(3_000)}`,
          progress: true,
        });
      });
      const turns: AgentLoopToolCall[][] = Array.from({ length: 8 }, () => [
        call("look"),
      ]);
      turns.push([call("finish", { reason: "Done" })]);
      const result = await runAgentLoop({
        messages: opening,
        model: scripted(turns),
        tools: [look, finishTool],
        subjectLabel: "the site",
        staleToolResultKeepRecent: 2,
        staleToolResultBatchSize: batchSize,
      });
      const answers = result.messages.filter(
        (message) =>
          message.role === "tool" && message.content.startsWith("Page"),
      );
      // A batch of four leaves two old answers whole until the next batch;
      // shortening immediately leaves exactly the two recent answers whole.
      expect(
        answers.filter((answer) =>
          answer.content.includes("Older answer shortened"),
        ),
      ).toHaveLength(batchSize === 4 ? 4 : 6);
      for (const recent of answers.slice(-2)) {
        expect(recent.content.length).toBeGreaterThan(3_000);
      }
    },
  );

  test("a silent tool returns an idle failure to the model and the run carries on", async () => {
    const traceDir = mkdtempSync(path.join(tmpdir(), "agent-loop-idle-"));
    const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
    process.env.NESTOR_RUN_TRACE_DIR = traceDir;
    let calls = 0;
    const hang = tool(
      "read",
      () => {
        calls += 1;
        return calls === 1
          ? new Promise(() => undefined)
          : Promise.resolve({ kind: "ok", content: "read", progress: true });
      },
      { failureKind: "browser" },
    );
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([
        [call("read")],
        [call("read")],
        [call("finish", { reason: "Done" })],
      ]),
      tools: [hang, finishTool],
      subjectLabel: "the site",
      ceilings: { toolIdleTimeoutMs: 1_000 },
    }).finally(() => {
      if (previousTraceDir === undefined)
        delete process.env.NESTOR_RUN_TRACE_DIR;
      else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
    });
    expect(result.ending).toBe("finished");
    // The give-up is ours, and the trace and pack say so for that call.
    const events = readdirSync(traceDir)
      .flatMap((file) =>
        readFileSync(path.join(traceDir, file), "utf8").trim().split("\n"),
      )
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.filter((event) => event.event === "ours")).toEqual([
      expect.objectContaining({
        toolCallId: "call_read_1_0",
        by: "packages/agent-runtime/src/agent-loop.ts:runAgentLoop/tool",
        kind: "timed_out",
        reason: "read stopped reporting progress (idle=1000)",
      }),
    ]);
    const gaveUp = result.messages.find(
      (message) =>
        message.role === "tool" &&
        message.content.includes("stopped reporting progress"),
    );
    expect(gaveUp).toBeDefined();
    expect(result.turnNotes.join("\n")).toContain("took too long");
  });

  test("a silent tool hands the model the host's fresh read instead of a bare give-up", async () => {
    let calls = 0;
    const hang = tool(
      "type",
      () => {
        calls += 1;
        return new Promise(() => undefined);
      },
      { failureKind: "browser" },
    );
    const reads: string[] = [];
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([[call("type")], [call("finish", { reason: "Done" })]]),
      tools: [hang, finishTool],
      subjectLabel: "the site",
      ceilings: { toolIdleTimeoutMs: 50 },
      afterToolIdle: {
        read: (name) => {
          reads.push(name);
          return Promise.resolve('Location · "Madrid"');
        },
        unresponsive: () => "unused",
      },
    });
    expect(calls).toBe(1);
    expect(reads).toEqual(["type"]);
    expect(result.ending).toBe("finished");
    const gaveUp = result.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId?.startsWith("call_type"),
    );
    expect(gaveUp?.content).toContain("stopped reporting progress");
    expect(gaveUp?.content).toContain("may still be running");
    expect(gaveUp?.content).toContain('Location · "Madrid"');
  });

  test("a silent tool whose subject cannot be read either ends the run as stalled, not silent", async () => {
    const model = scripted([[call("type")], [call("type")]]);
    const result = await runAgentLoop({
      messages: opening,
      model,
      tools: [
        tool("type", () => new Promise(() => undefined), {
          failureKind: "browser",
        }),
        finishTool,
      ],
      subjectLabel: "the site",
      ceilings: { toolIdleTimeoutMs: 50 },
      afterToolIdle: {
        read: () => new Promise(() => undefined),
        unresponsive: (name, idleMs) =>
          `The page stopped responding: ${name} and a read after it made no progress for ${idleMs} ms`,
      },
    });
    expect(model.calls).toBe(1);
    expect(result.ending).toBe("stalled");
    expect(result.reason).toBe(
      "The page stopped responding: type and a read after it made no progress for 50 ms.",
    );
    expect(result.turnNotes.join("\n")).toContain("stalled:");
  });

  test("calls planned after a silent tool wait for the model to decide from the fresh read", async () => {
    let clicks = 0;
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([
        [call("type"), call("click")],
        [call("finish", { reason: "Done" })],
      ]),
      tools: [
        tool("type", () => new Promise(() => undefined), {
          failureKind: "browser",
        }),
        tool("click", () => {
          clicks += 1;
          return Promise.resolve({ kind: "ok", content: "clicked" });
        }),
        finishTool,
      ],
      subjectLabel: "the site",
      ceilings: { toolIdleTimeoutMs: 50 },
      afterToolIdle: {
        read: () => Promise.resolve("The page now: a form"),
        unresponsive: () => "unused",
      },
    });
    expect(result.ending).toBe("finished");
    expect(clicks).toBe(0);
    const skipped = result.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId?.startsWith("call_click"),
    );
    expect(skipped?.content).toContain("This batch stopped before this call.");
  });

  test("a failed read after a silent tool goes back to the model and the run carries on", async () => {
    const result = await runAgentLoop({
      messages: opening,
      model: scripted([[call("type")], [call("finish", { reason: "Done" })]]),
      tools: [
        tool("type", () => new Promise(() => undefined), {
          failureKind: "browser",
          describeError: () => "The browser page closed",
        }),
        finishTool,
      ],
      subjectLabel: "the site",
      ceilings: { toolIdleTimeoutMs: 50 },
      afterToolIdle: {
        read: () => Promise.reject(new Error("Target closed")),
        unresponsive: () => "unused",
      },
    });
    expect(result.ending).toBe("finished");
    expect(
      result.messages.some(
        (message) =>
          message.role === "tool" &&
          message.content.includes(
            "Reading again afterwards also failed: The browser page closed.",
          ),
      ),
    ).toBe(true);
  });

  test("Stop still interrupts a hanging tool", async () => {
    const controller = new AbortController();
    const local = tool("local", () => new Promise(() => undefined));
    const pending = runAgentLoop({
      messages: opening,
      model: scripted([[call("local")]]),
      tools: [local, finishTool],
      subjectLabel: "the task",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    expect((await pending).ending).toBe("aborted");
  });

  test("a stop request lands while the model ignores its abort signal", async () => {
    const controller = new AbortController();
    const pending = runAgentLoop({
      messages: opening,
      model: { chatWithTools: () => new Promise(() => undefined) },
      tools: [finishTool],
      subjectLabel: "the site",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    const result = await pending;
    expect(result.ending).toBe("aborted");
  });

  test("a stop request lands even while a tool call is hanging", async () => {
    const controller = new AbortController();
    const hang = tool("read", () => new Promise(() => undefined), {
      failureKind: "browser",
    });
    const pending = runAgentLoop({
      messages: opening,
      model: scripted([[call("read")]]),
      tools: [hang, finishTool],
      subjectLabel: "the site",
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    const result = await pending;
    expect(result.ending).toBe("aborted");
  });

  test("a model that answers without a tool is nudged, not ended", async () => {
    const model: AgentLoopModel & { calls: number } = {
      calls: 0,
      chatWithTools: () => {
        model.calls += 1;
        return Promise.resolve(
          model.calls === 1
            ? { content: "thinking out loud" }
            : { content: "", toolCalls: [call("finish", { reason: "Done" })] },
        );
      },
    };
    const result = await runAgentLoop({
      messages: opening,
      model,
      tools: [finishTool],
      subjectLabel: "the site",
    });
    expect(result.ending).toBe("finished");
    expect(result.steps).toBe(2);
  });

  test("the host can take a reply in words as the finish, without another turn", async () => {
    const model: AgentLoopModel & { calls: number } = {
      calls: 0,
      chatWithTools: () => {
        model.calls += 1;
        return Promise.resolve({ content: "The form is filled in." });
      },
    };
    const replies: string[] = [];
    const result = await runAgentLoop({
      messages: opening,
      model,
      tools: [finishTool],
      subjectLabel: "the site",
      onReplyWithoutTool: (content) => {
        replies.push(content);
        return Promise.resolve({
          kind: "finish",
          finish: {
            reason: content,
            stuck: false,
            needsPerson: false,
            data: {},
          },
        });
      },
    });
    expect(replies).toEqual(["The form is filled in."]);
    expect(model.calls).toBe(1);
    expect(result.ending).toBe("finished");
    expect(result.finish?.reason).toBe("The form is filled in.");
  });

  test("a host that declines a reply in words leaves the usual reminder", async () => {
    const seen: string[] = [];
    const model: AgentLoopModel & { calls: number } = {
      calls: 0,
      chatWithTools: (messages) => {
        model.calls += 1;
        seen.push(messages.at(-1)?.content ?? "");
        return Promise.resolve(
          model.calls === 1
            ? { content: "I will look at the page first." }
            : { content: "", toolCalls: [call("finish", { reason: "Done" })] },
        );
      },
    };
    const result = await runAgentLoop({
      messages: opening,
      model,
      tools: [finishTool],
      subjectLabel: "the site",
      onReplyWithoutTool: () => Promise.resolve(null),
    });
    expect(result.ending).toBe("finished");
    expect(seen[1]).toBe(NO_TOOL_CALL_REMINDER);
    // Nothing ran, so the page cannot have changed: no nudge to re-read it.
    expect(seen[1]).toContain("page is unchanged since the last tool result");
    expect(seen[1]).toContain("next tool call");
    expect(seen[1]).not.toMatch(/look at the page again/iu);
  });
});

describe("per-request diagnostics", () => {
  test("reports each call's status, a reply without a call and calls a stopped batch skipped", async () => {
    const events: AgentLoopTurnEvent[] = [];
    let turn = 0;
    const model: AgentLoopModel = {
      chatWithTools: () => {
        turn += 1;
        if (turn === 1) return Promise.resolve({ content: "Thinking." });
        if (turn === 2)
          return Promise.resolve({
            content: "",
            toolCalls: [
              call("write", {}, "a"),
              call("refuse", {}, "b"),
              call("write", {}, "c"),
              call("missing", {}, "d"),
            ],
          });
        return Promise.resolve({ toolCalls: [call("finish", {}, "e")] });
      },
    };
    await runAgentLoop({
      messages: opening,
      model,
      tools: [
        tool("write", () =>
          Promise.resolve({ kind: "ok", content: "Written.", progress: true }),
        ),
        tool("refuse", () =>
          Promise.resolve({
            kind: "ok",
            status: "refused",
            content: "Refused.",
          }),
        ),
        finishTool,
      ],
      subjectLabel: "the site",
      onTurnEvent: (event) => events.push(event),
    });
    expect(events).toEqual([
      { type: "no_tool_reply" },
      { type: "tool_call", toolName: "write", status: "done" },
      { type: "tool_call", toolName: "refuse", status: "refused" },
      { type: "tool_call", toolName: "write", status: "not_attempted" },
      { type: "tool_call", toolName: "missing", status: "not_attempted" },
      { type: "tool_call", toolName: "finish", status: "finished" },
    ]);
  });

  test("reports a reconnect after a silent model connection", async () => {
    const events: AgentLoopTurnEvent[] = [];
    let calls = 0;
    await runAgentLoop({
      messages: opening,
      model: {
        chatWithTools: () => {
          calls += 1;
          return calls === 1
            ? new Promise(() => undefined)
            : Promise.resolve({ toolCalls: [call("finish")] });
        },
      },
      tools: [finishTool],
      subjectLabel: "the site",
      ceilings: { modelIdleTimeoutMs: 10 },
      onTurnEvent: (event) => events.push(event),
    });
    expect(events).toEqual([
      { type: "reconnected" },
      { type: "tool_call", toolName: "finish", status: "finished" },
    ]);
  });
});

test("a batch barrier skips later calls, pairs every result and observes once", async () => {
  const writes: string[] = [];
  const model = scripted([
    [call("write"), call("refuse"), call("write")],
    [call("finish")],
  ]);
  let observations = 0;
  const result = await runAgentLoop({
    messages: [{ role: "user", content: "Prepare the synthetic form." }],
    model,
    tools: [
      tool("write", () => {
        writes.push("write");
        return Promise.resolve({
          kind: "ok",
          content: "Written.",
          progress: true,
        });
      }),
      tool("refuse", () =>
        Promise.resolve({
          kind: "ok",
          content: "Not allowed.",
          status: "refused",
        }),
      ),
      finishTool,
    ],
    subjectLabel: "the synthetic form",
    afterToolBatch: () => {
      observations += 1;
      return Promise.resolve("Fresh page.");
    },
  });
  expect(writes).toEqual(["write"]);
  expect(observations).toBe(1);
  const toolResults = result.messages.filter(
    (message) => message.role === "tool",
  );
  expect(toolResults).toHaveLength(4);
  expect(toolResults[2]?.content).toContain("batch stopped");
  expect(model.calls).toBe(2);
});

test("stopBatch separates a page move from calls proposed for the previous step", async () => {
  let laterCalls = 0;
  const result = await runAgentLoop({
    messages: [{ role: "user", content: "Prepare." }],
    model: scripted([[call("move"), call("later")], [call("finish")]]),
    tools: [
      tool("move", () =>
        Promise.resolve({
          kind: "ok",
          content: "New step.",
          progress: true,
          stopBatch: true,
        }),
      ),
      tool("later", () => {
        laterCalls += 1;
        return Promise.resolve({ kind: "ok", content: "Unexpected." });
      }),
      finishTool,
    ],
    subjectLabel: "form",
  });
  expect(result.ending).toBe("finished");
  expect(laterCalls).toBe(0);
});

test("compaction lets a delta-observation host restore the complete current page", async () => {
  let restored = 0;
  const model = scripted([
    ...Array.from({ length: 12 }, () => [call("read")]),
    [call("finish")],
  ]);
  const result = await runAgentLoop({
    messages: opening,
    model,
    tools: [
      tool("read", () =>
        Promise.resolve({
          kind: "ok",
          content: "Synthetic page " + "x".repeat(1000),
        }),
      ),
      finishTool,
    ],
    subjectLabel: "the synthetic page",
    compactionMaxChars: 2000,
    staleToolResultChars: null,
    afterToolBatch: () => Promise.resolve("Page update."),
    onHistoryCompacted: () => {
      restored += 1;
      return "Complete current page with unchanged fields.";
    },
  });
  expect(restored).toBeGreaterThan(0);
  expect(
    result.messages.some(
      (message) =>
        message.content === "Complete current page with unchanged fields.",
    ),
  ).toBe(true);
  const calls = result.messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) =>
      message.role === "assistant"
        ? (message.toolCalls?.map((call) => call.id) ?? [])
        : [],
    );
  const results = result.messages
    .filter((message) => message.role === "tool")
    .flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    );
  expect(results).toEqual(calls);
});

test.each(["browser", undefined] as const)(
  "a step AbortError with an active run remains a failed step and can be retried (%s)",
  async (failureKind) => {
    const controller = new AbortController();
    let tries = 0;
    const result = await runAgentLoop({
      messages: opening,
      signal: controller.signal,
      subjectLabel: "the site",
      model: scripted([[call("read")], [call("read")], [call("finish")]]),
      tools: [
        tool(
          "read",
          () => {
            if (++tries === 1)
              return Promise.reject(
                new DOMException(
                  "The detail connection was interrupted",
                  "AbortError",
                ),
              );
            return Promise.resolve({
              kind: "ok",
              content: "Read successfully",
              progress: true,
            });
          },
          {
            ...(failureKind ? { failureKind } : {}),
            describeError: () => "The page request failed.",
          },
        ),
        finishTool,
      ],
    });
    expect(result.ending).toBe("finished");
    expect(tries).toBe(2);
    expect(controller.signal.aborted).toBe(false);
    expect(result.turnNotes.join(" ")).toContain(
      "detail connection was interrupted",
    );
    expect(
      result.messages.some(
        (message) =>
          message.role === "tool" &&
          message.content.includes("detail connection was interrupted"),
      ),
    ).toBe(true);
  },
);

describe("superseded page views", () => {
  test("a cacheable Apply history stays append-only with superseded views", async () => {
    const seen: AgentLoopMessage[][] = [];
    const page = "Original page " + "listing ".repeat(15_000);
    const result = await runAgentLoop({
      messages: [{ role: "user", content: page }],
      model: {
        chatWithTools: (messages, _tools, options) => {
          expect(options?.connection?.recoverOnIdle).toBeUndefined();
          seen.push(messages);
          return Promise.resolve({
            appendOnlyHistory: true,
            toolCalls: [seen.length === 1 ? call("look") : call("finish")],
          });
        },
      },
      tools: [
        tool("look", () =>
          Promise.resolve({ kind: "ok", content: "New page" }),
        ),
        finishTool,
      ],
      subjectLabel: "the application",
      staleToolResultChars: null,
      supersededContent: () => [{ index: 0, content: "Superseded page" }],
    });
    expect(result.ending).toBe("finished");
    expect(seen[1]?.slice(0, seen[0]?.length)).toEqual(seen[0]);
  });

  test("fold before the next request, and the model can read them back word for word", async () => {
    const seen: AgentLoopMessage[][] = [];
    let page = 0;
    const view = (n: number) => `VIEW ${n} ${"listing ".repeat(3_000)}`;
    const model: AgentLoopModel = {
      chatWithTools: (messages) => {
        seen.push(messages.map((message) => ({ ...message })));
        const turn = seen.length;
        return Promise.resolve({
          content: "",
          toolCalls: [
            turn <= 2
              ? call("look", {}, `look_${turn}`)
              : turn === 3
                ? call("read_context_history", { archive: 1 }, "read")
                : call("finish", {}, "done"),
          ],
        });
      },
    };
    let readBack = "";
    const result = await runAgentLoop({
      messages: [
        { role: "system", content: "rules" },
        { role: "user", content: view(0) },
      ],
      model,
      tools: [
        tool("look", () =>
          Promise.resolve({ kind: "ok", content: view(++page) }),
        ),
        finishTool,
      ],
      subjectLabel: "the site",
      supersededContent: (messages) => {
        // Every view but the newest is superseded.
        const newest = `VIEW ${page} `;
        return messages.flatMap((message, index) =>
          message.role !== "system" &&
          message.content.startsWith("VIEW ") &&
          !message.content.startsWith(newest)
            ? [{ index, content: `[${message.content.slice(0, 6)} folded]` }]
            : [],
        );
      },
      onToolTiming: () => undefined,
    });
    expect(result.ending).toBe("finished");
    // Request 2: the opening view is folded, the first look whole.
    expect(seen[1]![1]!.content).toBe(
      "[VIEW 0 folded] [Exact earlier message: read_context_history archive 1.]",
    );
    expect(seen[1]![3]!.content).toBe(view(1));
    // Request 3: views 0 and 1 are folded; only view 2 is whole.
    expect(seen[2]!.filter((m) => m.content.startsWith("VIEW "))).toEqual([
      expect.objectContaining({ content: view(2) }),
    ]);
    readBack = seen[3]!.at(-1)!.content;
    expect(JSON.parse(readBack)).toMatchObject({
      archive: 1,
      messages: [{ role: "user", content: view(0) }],
    });
  });
});
