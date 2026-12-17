import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveAudioChunkInput } from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, vi } from "vitest";
import { createLiveAssistant } from "../src/live-assistant";
import type { LiveRouteFactories, StreamingEngine } from "../src/live-routes";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

export function setup(answerRoute?: LiveRouteFactories["answer"]): {
  assistant: ReturnType<typeof createLiveAssistant>;
  resolveJob: ReturnType<typeof vi.fn>;
  answer: import("vitest").Mock<LiveAnswerModel["answer"]>;
  captions: Array<Parameters<StreamingEngine["open"]>[0]>;
  job: { id: number; company: string; title: string };
} {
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
      answer:
        answerRoute ??
        (() => ({
          ok: true,
          label: "fake",
          value: { model: "fake", reasoningEffort: "low", answer },
        })),
    },
  });
  cleanup.push(() => {
    assistant.shutdown();
    rmSync(folder, { recursive: true, force: true });
  });
  return { assistant, resolveJob, answer, captions, job };
}

export function packet(sessionId: string): LiveAudioChunkInput {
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
