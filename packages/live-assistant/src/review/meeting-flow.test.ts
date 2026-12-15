import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveAudioChunkInput } from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createLiveAssistant } from "../live-assistant";
import type { StreamingEngine } from "../live-routes";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function setup() {
  const folder = mkdtempSync(path.join(os.tmpdir(), "meeting-test-"));
  const job = { id: 42, company: "Example", title: "Designer" };
  const resolveJob = vi.fn((_id: number, includeResume: boolean) => ({
    job,
    prep: {
      facts: {
        job,
        location: "Berlin",
        pay: null,
        source: "Example",
        board: null,
        postedAt: null,
        submittedAt: null,
        url: null,
        team: "",
        skills: [],
        overview: "Design tools",
      },
      posting: "Full posting body",
      openings: () =>
        Promise.resolve({
          roles: ["Berlin", "Paris"].map((location) => ({
            title: "Lead",
            location,
            pay: "EUR 90k",
            url: null,
            postedAt: null,
          })),
          source: "Saved roles",
          partial: false,
        }),
    },
    context: includeResume ? "posting + private CV" : "posting",
  }));
  const answer = vi
    .fn<LiveAnswerModel["answer"]>()
    .mockResolvedValue("Summary text");
  const captions: Array<Parameters<StreamingEngine["open"]>[0]> = [];
  const engine: StreamingEngine = {
    label: "test",
    open(publish) {
      captions.push(publish);
      let last: LiveAudioChunkInput | undefined;
      return {
        write(chunk) {
          last = chunk;
          publish(chunk, "How do");
        },
        finish() {
          if (last)
            publish({ ...last, endOfUtterance: true }, "How do you test?");
          return Promise.resolve();
        },
        close() {},
      };
    },
  };
  const assistant = createLiveAssistant({
    store: createLiveAssistantStore({
      filePath: path.join(folder, "test.sqlite"),
    }),
    resolveJob,
    captureScreen: () => Promise.reject(new Error("No screen")),
    routes: {
      transcription: () => ({ ok: true, value: engine, label: "speech" }),
      answer: () => ({
        ok: true,
        label: "fake",
        value: { model: "fake", reasoningEffort: "low", answer },
      }),
    },
  });
  cleanup.push(() => {
    assistant.shutdown();
    rmSync(folder, { recursive: true, force: true });
  });
  return { assistant, resolveJob, answer, captions, job };
}

function packet(sessionId: string): LiveAudioChunkInput {
  const at = new Date().toISOString();
  return {
    sessionId,
    speaker: "them",
    mimeType: "audio/pcm",
    startedAt: at,
    endedAt: at,
    bytes: new Uint8Array(3072),
    endOfUtterance: false,
  };
}

test("end flushes the last words before summarizing and exports only the job link", async () => {
  const { assistant, resolveJob, answer, job } = setup();
  assistant.updateSettings({
    autoSummary: true,
    transcription: { streaming: true },
    questions: { mode: "automatic" },
  });
  const session = assistant.startSession({ jobId: 42, includeResume: true });
  expect(resolveJob).toHaveBeenCalledWith(42, true);
  expect(session.title).toBe("Example — Designer");
  assistant.receiveAudio(packet(session.id));
  expect(assistant.getSession(session.id)?.lines).toEqual([]);
  await assistant.answerNow();
  expect(answer.mock.calls[0]?.[0].messages[0]?.text).toContain(
    "posting + private CV",
  );
  assistant.addNote({ sessionId: session.id, body: "Follow up Monday." });
  await assistant.endSession();
  expect(answer).toHaveBeenCalledTimes(2);
  const prompt = answer.mock.calls[1]?.[0].messages[0]?.text;
  expect(prompt).toContain("How do you test?");
  expect(prompt).toContain("Follow up Monday.");
  expect(prompt).not.toContain("private CV");
  expect(assistant.getSession(session.id)?.summary?.text).toBe("Summary text");
  expect(assistant.listSessions()[0]?.job).toEqual(job);
  for (const format of ["markdown", "json"] as const) {
    const { content } = assistant.exportSession({
      sessionId: session.id,
      format,
    });
    expect(content).toContain("Summary text");
    expect(content).toContain("Example");
    expect(content).not.toContain("private CV");
  }
});

test("stale captions are ignored and answering a draft suppresses the final automatic turn", async () => {
  const { assistant, answer, captions } = setup();
  assistant.updateSettings({
    transcription: { streaming: true },
    questions: { mode: "automatic" },
  });
  const session = assistant.startSession({});
  const chunk = packet(session.id);
  assistant.receiveAudio(chunk);
  assistant.togglePause();
  assistant.togglePause();
  captions[0]?.({ ...chunk, endOfUtterance: true }, "stale");
  assistant.receiveAudio(chunk);
  await assistant.answerNow();
  captions[1]?.({ ...chunk, endOfUtterance: true }, "Final words");
  expect(assistant.getState().lines.map((line) => line.text)).toEqual([
    "Final words",
  ]);
  expect(answer).toHaveBeenCalledTimes(1);
  captions[1]?.({ ...chunk, endOfUtterance: true }, "Another question?");
  expect(answer).toHaveBeenCalledTimes(2);
  await assistant.endSession();
  expect(answer).toHaveBeenCalledTimes(2);
});

test("summaries are opt-in, retry preserves a good result, deletion cancels generation", async () => {
  const { assistant, answer } = setup();
  const { id } = assistant.startSession({});
  assistant.addNote({ sessionId: id, body: "Design review" });
  await assistant.endSession();
  expect(answer).not.toHaveBeenCalled();
  assistant.linkJob({ sessionId: id, jobId: 42 });
  expect(assistant.getSession(id)?.session.job?.company).toBe("Example");
  assistant.linkJob({ sessionId: id, jobId: null });
  expect(assistant.getSession(id)?.session.job).toBeUndefined();
  assistant.summarize(id);
  await vi.waitFor(() =>
    expect(assistant.getSession(id)?.summary?.pending).toBe(false),
  );
  answer.mockRejectedValueOnce(new Error("Offline"));
  assistant.summarize(id);
  await vi.waitFor(() =>
    expect(assistant.getSession(id)?.summary).toMatchObject({
      text: "Summary text",
      error: "Offline",
    }),
  );
  answer.mockImplementationOnce(
    ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  );
  assistant.summarize(id);
  assistant.deleteSession(id);
  expect(answer.mock.calls.at(-1)?.[0].signal.aborted).toBe(true);
  expect(assistant.getSession(id)).toBeNull();
});

test("prep uses the chosen round before and during the call without becoming meeting content", async () => {
  const { assistant, answer } = setup();
  const selected = { jobId: 42, interview: "mixed" } as const;
  await assistant.prepare({ ...selected, action: "select" });
  expect(answer).not.toHaveBeenCalled();
  await assistant.prepare({
    ...selected,
    action: "openings",
    region: "berLIN",
  });
  await assistant.prepare({ ...selected, action: "summarize" });
  expect(assistant.listSessions()).toEqual([]);
  expect(answer.mock.calls[0]?.[0].system).toContain(
    "Introduction and technical",
  );
  const request = answer.mock.calls[0]?.[0].messages[0]?.text;
  expect(request).toContain("Full posting body");
  expect(request).toContain("Berlin");
  expect(request).not.toContain("Paris");
  const { id } = assistant.startSession({ ...selected, includeResume: true });
  expect(assistant.getState().brief?.summary).toBe("Summary text");
  await assistant.prepare({
    ...selected,
    action: "ask",
    question: "Private prep question",
    context: "Portfolio review",
  });
  expect(answer.mock.calls[1]?.[0].messages[0]?.text).not.toContain(
    "private CV",
  );
  expect(assistant.getState().brief?.chat?.at(-1)?.question).toBe(
    "Private prep question",
  );
  expect(assistant.getState().turns).toEqual([]);
  await expect(assistant.prepare({ action: "clear" })).rejects.toThrow(
    "End the call",
  );
  await assistant.ask({ question: "Live question" });
  expect(answer.mock.calls[2]?.[0].system).toContain(
    "Introduction and technical",
  );
  answer.mockResolvedValueOnce("Company overview");
  await assistant.prepare({ ...selected, action: "company" });
  expect(assistant.getState().brief).toMatchObject({
    summary: "Summary text",
    companySummary: "Company overview",
  });
  expect(answer.mock.calls[3]?.[0].messages[0]?.text).not.toContain(
    "private CV",
  );
  await assistant.endSession();
  expect(assistant.getState().brief).toBeNull();
  expect(assistant.getSession(id)?.session.interview).toBe("mixed");
  const { content } = assistant.exportSession({ sessionId: id });
  expect(content).toContain("Introduction + technical");
  expect(content).not.toContain("Private prep question");
  expect(content).not.toContain("Full posting body");
});

function deferredAnswer() {
  let resolve!: (answer: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

test("switching rounds or ending a call drops stale work even if the provider ignores abort", async () => {
  const { assistant, answer } = setup();
  const intro = { jobId: 42, interview: "intro" } as const;
  const tech = { jobId: 42, interview: "technical" } as const;
  await assistant.prepare({ ...intro, action: "select" });
  const pending = deferredAnswer();
  answer.mockReturnValueOnce(pending.promise);
  const old = assistant.prepare({ ...intro, action: "summarize" });
  expect(answer.mock.calls[0]?.[0].system).toContain("Introduction call");
  await assistant.prepare({ ...tech, action: "select" });
  expect(answer.mock.calls[0]?.[0].signal.aborted).toBe(true);
  pending.resolve("Old brief");
  await old;
  expect(assistant.getState().brief?.summary).toBeUndefined();
  await assistant.prepare({ ...tech, action: "summarize" });
  expect(answer.mock.calls[1]?.[0].system).toContain("Technical interview");
  answer.mockRejectedValueOnce(new Error("Offline"));
  await assistant.prepare({ ...tech, action: "summarize" });
  expect(assistant.getState().brief).toMatchObject({
    summary: "Summary text",
    error: "Offline",
  });
  assistant.startSession(tech);
  const late = deferredAnswer();
  answer.mockReturnValueOnce(late.promise);
  const ask = assistant.prepare({
    ...tech,
    action: "ask",
    question: "What skills?",
  });
  await assistant.endSession();
  late.resolve("Late answer");
  await ask;
  expect(assistant.getState().brief).toBeNull();
  await assistant.prepare({ ...tech, action: "select" });
  expect(assistant.getState().brief?.chat).toEqual([]);
});
