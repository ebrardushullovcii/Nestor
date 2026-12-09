import {
  JOB_COMMANDS,
  type AssistantContextReference,
  type AssistantEvent,
  type JobCommandName,
} from "@nestor/contracts";
import { createAssistantRepository } from "@nestor/db";
import { createJobSitesStore, openJobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJobCommandRunner } from "../../job-commands";
import { createProfileServiceHarness } from "../../profile-service.test-support";
import { assistantCommandTools } from "../command-tools";
import { createScriptedAssistantModelHandle } from "../model-handle";
import type { AssistantHostPorts } from "../ports";
import { ASSISTANT_SYSTEM_PROMPT } from "../prompt";
import { AssistantSessionHost } from "../session-host";
import { assistantTestReads } from "../store-reads.test-support";
import type { AssistantToolContext } from "../tool-kit";
import { buildAssistantToolCatalog } from "./index";
import { probeJobSources } from "./job-source-probe";
import { batchManageJobSourcesTool, probeJobSourcesTool } from "./jobs-tools";

function jsonResponse(payload: unknown, status = 200, url?: string): Response {
  const response = new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
  if (url) {
    Object.defineProperty(response, "url", { value: url });
  }
  return response;
}

function htmlResponse(
  html: string,
  options: {
    status?: number;
    headers?: Record<string, string>;
    url?: string;
  } = {},
): Response {
  const response = new Response(html, {
    status: options.status ?? 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...(options.headers ?? {}),
    },
  });
  if (options.url) {
    Object.defineProperty(response, "url", { value: options.url });
  }
  return response;
}

function defaultContext(): AssistantContextReference {
  return {
    screen: "profile",
    route: "/job-finder/profile?section=sources",
    sectionLabel: "Job sites",
    focus: null,
    list: null,
    editor: null,
    browser: null,
    selectedText: null,
    mentions: [],
    attachments: [],
    capturedAt: "2026-12-09T12:00:00.000Z",
  };
}

describe("probe_job_sources and batch_manage_job_sources", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("probes Greenhouse, Ashby, Lever (US & EU), generic careers pages, 404s, anti-bot walls, redirects, and already-added URLs concurrently", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;

        if (
          url ===
          "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"
        ) {
          return Promise.resolve(
            jsonResponse({
              jobs: [
                {
                  id: 101,
                  title: "Staff TypeScript Engineer",
                  absolute_url: "https://boards.greenhouse.io/acme/jobs/101",
                  location: { name: "Remote - Europe" },
                  content: "<p>Build distributed systems.</p>",
                },
                {
                  id: 102,
                  title: "AI Platform Engineer",
                  absolute_url: "https://boards.greenhouse.io/acme/jobs/102",
                  location: { name: "Berlin, Germany" },
                  content: "<p>LLM tooling.</p>",
                },
              ],
            }),
          );
        }
        if (url === "https://api.ashbyhq.com/posting-api/job-board/linear") {
          return Promise.resolve(
            jsonResponse({
              jobs: [
                {
                  id: "ash-1",
                  title: "Product Engineer",
                  jobUrl: "https://jobs.ashbyhq.com/linear/ash-1",
                  location: "Remote",
                  descriptionPlain: "Craft fast software.",
                },
              ],
            }),
          );
        }
        if (url === "https://api.lever.co/v0/postings/vercel?mode=json") {
          return Promise.resolve(
            jsonResponse([
              {
                id: "lev-1",
                text: "Frontend Infrastructure Engineer",
                hostedUrl: "https://jobs.lever.co/vercel/lev-1",
                categories: { location: "Remote - US / EU" },
                descriptionPlain: "Next.js runtime.",
              },
            ]),
          );
        }
        if (url === "https://api.eu.lever.co/v0/postings/euroco?mode=json") {
          return Promise.resolve(
            jsonResponse([
              {
                id: "lev-eu-1",
                text: "Senior Backend Engineer",
                hostedUrl: "https://jobs.eu.lever.co/euroco/lev-eu-1",
                categories: { location: "Munich, Germany" },
                descriptionPlain: "EU data platform.",
              },
            ]),
          );
        }
        if (
          url ===
          "https://boards-api.greenhouse.io/v1/boards/deadco/jobs?content=true"
        ) {
          return Promise.resolve(new Response("Not found", { status: 404 }));
        }
        if (url === "https://careers.redirect-to-gh.test/jobs") {
          return Promise.resolve(
            htmlResponse("<html><title>Redirected</title></html>", {
              status: 200,
              url: "https://boards.greenhouse.io/acme",
            }),
          );
        }
        if (url === "https://careers.jsonld.test/jobs") {
          return Promise.resolve(
            htmlResponse(
              `<html><head><title>Careers</title><script type="application/ld+json">${JSON.stringify(
                [
                  {
                    "@type": "JobPosting",
                    title: "Full-Stack AI Engineer",
                    jobLocationType: "TELECOMMUTE",
                    applicantLocationRequirements: { name: "Europe" },
                  },
                  {
                    "@type": "JobPosting",
                    title: "Design Engineer",
                    jobLocation: {
                      address: {
                        addressLocality: "Pristina",
                        addressCountry: "XK",
                      },
                    },
                  },
                ],
              )}</script></head><body>Open roles</body></html>`,
              { status: 200, url },
            ),
          );
        }
        if (url === "https://careers.plain-spa.test/openings") {
          return Promise.resolve(
            htmlResponse(
              "<html><head><title>Openings</title></head><body><div id='app'></div></body></html>",
              { status: 200, url },
            ),
          );
        }
        if (url === "https://blocked-board.test/jobs") {
          return Promise.resolve(
            htmlResponse(
              "<html><head><title>Just a moment...</title></head><body><script src='/cdn-cgi/challenge-platform/h/b/orchestrate'></script></body></html>",
              {
                status: 403,
                headers: { "cf-mitigated": "challenge" },
                url,
              },
            ),
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      });

    const results = await probeJobSources({
      urls: [
        "https://boards.greenhouse.io/acme",
        "https://jobs.ashbyhq.com/linear",
        "https://jobs.lever.co/vercel",
        "https://jobs.eu.lever.co/euroco",
        "https://boards.greenhouse.io/deadco",
        "https://careers.redirect-to-gh.test/jobs",
        "https://careers.jsonld.test/jobs",
        "https://careers.plain-spa.test/openings",
        "https://blocked-board.test/jobs",
        "not a valid url",
      ],
      existingSiteUrls: ["https://jobs.ashbyhq.com/linear/"],
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(results).toHaveLength(10);

    // Greenhouse live board
    expect(results[0]).toEqual({
      url: "https://boards.greenhouse.io/acme",
      canonicalUrl: "https://boards.greenhouse.io/acme",
      reachable: true,
      statusCode: 200,
      detectedProvider: "greenhouse",
      sampleJobCount: 2,
      sampleTitles: ["Staff TypeScript Engineer", "AI Platform Engineer"],
      sampleLocations: ["Remote - Europe", "Berlin, Germany"],
      antiBotDetected: false,
      antiBotReason: null,
      alreadyAdded: false,
      error: null,
    });

    // Ashby live board + alreadyAdded trailing-slash match
    expect(results[1]).toMatchObject({
      detectedProvider: "ashby",
      reachable: true,
      statusCode: 200,
      sampleJobCount: 1,
      sampleTitles: ["Product Engineer"],
      sampleLocations: ["Remote"],
      alreadyAdded: true,
      antiBotDetected: false,
      error: null,
    });

    // Lever US & EU
    expect(results[2]).toMatchObject({
      detectedProvider: "lever",
      reachable: true,
      sampleJobCount: 1,
      sampleTitles: ["Frontend Infrastructure Engineer"],
    });
    expect(results[3]).toMatchObject({
      detectedProvider: "lever",
      reachable: true,
      sampleJobCount: 1,
      sampleTitles: ["Senior Backend Engineer"],
      sampleLocations: ["Munich, Germany"],
    });

    // Dead 404 ATS board
    expect(results[4]).toMatchObject({
      detectedProvider: "greenhouse",
      reachable: false,
      statusCode: 404,
      sampleJobCount: null,
      sampleTitles: [],
      alreadyAdded: false,
    });
    expect(results[4]?.error).toBeTruthy();

    // Generic careers URL redirecting to Greenhouse board resolves ATS feed!
    expect(results[5]).toMatchObject({
      url: "https://careers.redirect-to-gh.test/jobs",
      canonicalUrl: "https://boards.greenhouse.io/acme",
      reachable: true,
      statusCode: 200,
      detectedProvider: "greenhouse",
      sampleJobCount: 2,
    });

    // Generic careers page with JSON-LD JobPostings
    expect(results[6]).toMatchObject({
      detectedProvider: null,
      reachable: true,
      statusCode: 200,
      sampleJobCount: 2,
      sampleTitles: ["Full-Stack AI Engineer", "Design Engineer"],
      sampleLocations: ["Remote (Europe)", "Pristina, XK"],
      antiBotDetected: false,
      error: null,
    });

    // Generic SPA careers page without JSON-LD reports null (unknown), never false 0
    expect(results[7]).toMatchObject({
      detectedProvider: null,
      reachable: true,
      statusCode: 200,
      sampleJobCount: null,
      sampleTitles: [],
      antiBotDetected: false,
      error: null,
    });

    // Anti-bot challenge page reports factual antiBotDetected: true and reason
    expect(results[8]).toMatchObject({
      reachable: false,
      statusCode: 403,
      antiBotDetected: true,
      antiBotReason: "header:cf-mitigated",
    });
    expect(results[8]?.error).toContain("anti-bot");

    // Malformed URL returns clean error without failing the batch
    expect(results[9]).toMatchObject({
      url: "not a valid url",
      canonicalUrl: null,
      reachable: false,
      statusCode: null,
      error: "Invalid public http or https URL.",
    });
  });

  it("carries probed provider/sampleJobCount into batch_manage_job_sources card and syncs Undo through AssistantSessionHost", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (
        url ===
        "https://boards-api.greenhouse.io/v1/boards/synthco/jobs?content=true"
      ) {
        return Promise.resolve(
          jsonResponse({
            jobs: [
              {
                id: 1,
                title: "TypeScript Engineer",
                absolute_url: "https://boards.greenhouse.io/synthco/jobs/1",
                location: { name: "Remote" },
              },
              {
                id: 2,
                title: "AI Systems Engineer",
                absolute_url: "https://boards.greenhouse.io/synthco/jobs/2",
                location: { name: "Berlin" },
              },
            ],
          }),
        );
      }
      return Promise.resolve(
        htmlResponse(
          "<html><head><title>Careers</title></head><body>Jobs</body></html>",
          {
            status: 200,
            url,
          },
        ),
      );
    });

    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://already.example.test/jobs" });

    const harness = createProfileServiceHarness();
    const repository = createAssistantRepository({ filePath: ":memory:" });
    const runJobCommand = createJobCommandRunner({ store });
    const jobCommands = assistantCommandTools(JOB_COMMANDS, runJobCommand, {
      group: "jobs",
    });
    const ports: AssistantHostPorts = {
      ...assistantTestReads(harness.service),
      readCommand: async (name, input) => {
        if (name === "list_sites" || name === "get_site") {
          return (await runJobCommand(name as JobCommandName, input)) as never;
        }
        return assistantTestReads(harness.service).readCommand(name, input);
      },
      commands: jobCommands,
      batchManageJobSources: (input) => {
        const result = sites.batchManage(input);
        return Promise.resolve({ ...result, ...sites.takeUndo() });
      },
      checkSource: () => Promise.resolve(),
      listDocuments: () => Promise.resolve([]),
      readDocumentText: () => Promise.resolve(null),
      loadDocumentFile: () =>
        Promise.resolve({
          name: "x",
          mimeType: "text/plain",
          bytes: new Uint8Array(),
        }),
      importResumeDocument: () => Promise.resolve(),
      publishWorkspaceUpdate: () => undefined,
    };

    const events: AssistantEvent[] = [];
    let step = 0;
    const modelHandle = createScriptedAssistantModelHandle();
    const scriptedHandle: typeof modelHandle = {
      ...modelHandle,
      createModel: () => ({
        chatWithTools: () => {
          step += 1;
          if (step === 1) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_load",
                  type: "function" as const,
                  function: {
                    name: "load_tools",
                    arguments: JSON.stringify({
                      groups: [],
                      names: ["probe_job_sources", "batch_manage_job_sources"],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          if (step === 2) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_probe",
                  type: "function" as const,
                  function: {
                    name: "probe_job_sources",
                    arguments: JSON.stringify({
                      urls: [
                        "https://boards.greenhouse.io/synthco",
                        "https://careers.regional.test/jobs",
                        "https://already.example.test/jobs",
                      ],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          if (step === 3) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_batch_add",
                  type: "function" as const,
                  function: {
                    name: "batch_manage_job_sources",
                    arguments: JSON.stringify({
                      action: "add",
                      requestSummary: "Remote TypeScript and regional boards",
                      sources: [
                        {
                          url: "https://boards.greenhouse.io/synthco",
                          label: "SynthCo",
                          reason: "2 live TypeScript/AI roles",
                          region: "Remote / Berlin",
                        },
                        {
                          url: "https://careers.regional.test/jobs",
                          label: "Regional Careers",
                          reason: "Local board",
                          region: "Regional",
                        },
                        {
                          url: "https://already.example.test/jobs",
                          label: "Already Added",
                        },
                      ],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          return Promise.resolve({
            content:
              "Added SynthCo and Regional Careers to your Job sites, and skipped Already Added.",
            finishReason: "stop" as const,
          });
        },
      }),
    };

    const host = new AssistantSessionHost({
      repository,
      service: harness.service,
      ports,
      resolveModel: () => ({ kind: "ready", handle: scriptedHandle }),
      publish: (event) => events.push(event),
      log: () => undefined,
    });

    try {
      const sent = await host.sendMessage({
        conversationId: null,
        clientMessageId: "client_1",
        text: "Find remote TypeScript/AI boards and regional boards and add them",
        context: defaultContext(),
      });

      const deadline = Date.now() + 5_000;
      let reply = null;
      while (Date.now() < deadline) {
        const view = await host.readConversation({
          conversationId: sent.conversationId,
        });
        const assistantMessage = view.messages.find(
          (message) => message.role === "assistant",
        );
        if (assistantMessage && !view.activeTurn) {
          reply = assistantMessage;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }

      expect(reply).toBeTruthy();
      if (!reply) throw new Error("Expected assistant reply");
      const card = reply.parts.find((part) => part.type === "added_sources");
      expect(card, JSON.stringify(reply.parts)).toBeDefined();
      expect(card?.type).toBe("added_sources");
      if (card?.type !== "added_sources")
        throw new Error("Expected added_sources");

      expect(card.status).toBe("applied");
      expect(card.receiptId).toBeTruthy();
      expect(card.added).toHaveLength(2);
      expect(card.added[0]).toMatchObject({
        label: "SynthCo",
        url: "https://boards.greenhouse.io/synthco",
        detectedProvider: "greenhouse",
        sampleJobCount: 2,
        region: "Remote / Berlin",
      });
      expect(card.added[1]).toMatchObject({
        label: "Regional Careers",
        url: "https://careers.regional.test/jobs",
        detectedProvider: null,
        sampleJobCount: null,
      });
      expect(card.skippedDuplicates).toHaveLength(1);
      expect(sites.counts().all).toBe(3);

      // 1-click Undo batch deletes both added sites and syncs the persisted card to "undone".
      const undoOutcome = await host.undoChange(
        sent.conversationId,
        card.receiptId!,
      );
      expect(undoOutcome.receipt.status).toBe("undone");
      expect(sites.counts().all).toBe(1);
      expect(sites.list().rows[0]?.url).toBe(
        "https://already.example.test/jobs",
      );

      const afterView = await host.readConversation({
        conversationId: sent.conversationId,
      });
      const updatedReply = afterView.messages.find(
        (message) => message.id === reply.id,
      );
      const updatedCard = updatedReply?.parts.find(
        (part) => part.type === "added_sources",
      );
      expect(
        updatedCard?.type === "added_sources" ? updatedCard.status : null,
      ).toBe("undone");
    } finally {
      await host.shutdown();
      store.close();
    }
  });

  it("validates batch_manage_job_sources inputs and supports direct batch remove", async () => {
    expect(
      batchManageJobSourcesTool.input.safeParse({ action: "add", sources: [] })
        .success,
    ).toBe(false);
    expect(
      batchManageJobSourcesTool.input.safeParse({
        action: "remove",
        sources: [],
      }).success,
    ).toBe(false);
    expect(
      batchManageJobSourcesTool.input.safeParse({
        action: "remove",
        batchId: "batch_1",
      }).success,
    ).toBe(true);

    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    try {
      const added = sites.batchManage({
        action: "add",
        batchId: "batch_42",
        sources: [{ url: "https://jobs.ashbyhq.com/synth", label: "Synth" }],
      });
      expect(added.added).toHaveLength(1);

      const recordChange = vi.fn().mockResolvedValue({
        receipt: { id: "receipt_rm_1" },
        part: {
          type: "change",
          receiptId: "receipt_rm_1",
          target: "app_command",
          targetId: "batch_42",
          summary: "Removed 1 job site. Saved jobs remain.",
          fields: ["Removed Synth"],
          preview: [],
          status: "applied",
          unsaved: false,
        },
      });
      const fakeContext = {
        ports: {
          batchManageJobSources: (
            input: Parameters<typeof sites.batchManage>[0],
          ) => {
            const res = sites.batchManage(input);
            return Promise.resolve({ ...res, ...sites.takeUndo() });
          },
          publishWorkspaceUpdate: vi.fn(),
        },
        session: {
          conversationId: "conv_rm",
          assertCurrent: () => undefined,
          createId: (prefix: string) => `${prefix}_1`,
          recordChange,
        },
      } as unknown as AssistantToolContext;

      const parsed = batchManageJobSourcesTool.input.parse({
        action: "remove",
        batchId: "batch_42",
      });
      const result = await batchManageJobSourcesTool.execute(
        parsed,
        fakeContext,
      );
      expect(result.data).toMatchObject({
        batchId: "batch_42",
        added: [],
        skippedDuplicates: [],
        removed: [{ label: "Synth", url: "https://jobs.ashbyhq.com/synth" }],
      });
      expect(recordChange).toHaveBeenCalledOnce();
      expect(sites.counts().all).toBe(0);
    } finally {
      store.close();
    }
  });

  it("wires probe_job_sources and batch_manage_job_sources into the assistant catalog and system prompt", async () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("strictly user-initiated");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("probe_job_sources");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("batch_manage_job_sources");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("read_profile");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("403, 429 or anti-bot");

    expect(probeJobSourcesTool.group).toBe("jobs");
    expect(probeJobSourcesTool.effect).toBe("read");
    expect(batchManageJobSourcesTool.group).toBe("jobs");

    const flatNames = buildAssistantToolCatalog({
      mode: "flat",
      browserAvailable: true,
    }).map((tool) => tool.name);
    expect(flatNames).toEqual(
      expect.arrayContaining(["probe_job_sources", "batch_manage_job_sources"]),
    );

    const loaded: string[] = [];
    const grouped = buildAssistantToolCatalog({
      mode: "grouped",
      browserAvailable: true,
      screen: "profile",
      onLoadToolNames: (names) => loaded.push(...names),
    });
    const loader = grouped.find((tool) => tool.name === "load_tools")!;
    await loader.execute(
      {
        groups: [],
        names: ["probe_job_sources", "batch_manage_job_sources"],
      },
      {} as never,
    );
    expect(loaded).toEqual(["probe_job_sources", "batch_manage_job_sources"]);
  });

  it("dedupes ATS host aliases and cleanly handles Undo batch after per-row removal or user rename", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (
        url ===
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"
      ) {
        return Promise.resolve(jsonResponse({ jobs: [] }));
      }
      return Promise.resolve(htmlResponse("<html><body>Careers</body></html>"));
    });

    // ATS host alias (boards.greenhouse.io/acme vs job-boards.greenhouse.io/Acme)
    // is detected as alreadyAdded during probe.
    const aliasProbe = await probeJobSources({
      urls: ["https://job-boards.greenhouse.io/Acme/?utm_source=google"],
      existingSiteUrls: ["https://boards.greenhouse.io/acme"],
    });
    expect(aliasProbe[0]?.alreadyAdded).toBe(true);

    // End-to-end Undo batch after removing one row individually:
    // status becomes "undone" with zero false conflict message.
    const harness = createProfileServiceHarness();
    const repository = createAssistantRepository({ filePath: ":memory:" });
    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://boards.greenhouse.io/acme" });
    const runCommand = createJobCommandRunner({ store });
    const commands = assistantCommandTools(JOB_COMMANDS, runCommand, {
      group: "jobs",
    });

    const ports: AssistantHostPorts = {
      ...assistantTestReads(harness.service),
      commands,
      readCommand: async (name, input) => {
        if (name === "list_sites" || name === "get_site") {
          return (await runCommand(name as JobCommandName, input)) as never;
        }
        return assistantTestReads(harness.service).readCommand(name, input);
      },
      batchManageJobSources: (input) => {
        const res = sites.batchManage(input);
        return Promise.resolve({ ...res, ...sites.takeUndo() });
      },
      checkSource: () => Promise.resolve(),
      listDocuments: () => Promise.resolve([]),
      readDocumentText: () => Promise.resolve(null),
      loadDocumentFile: () =>
        Promise.resolve({
          name: "x",
          mimeType: "text/plain",
          bytes: new Uint8Array(),
        }),
      importResumeDocument: () => Promise.resolve(),
      publishWorkspaceUpdate: () => undefined,
    };

    let turn = 0;
    const baseHandle = createScriptedAssistantModelHandle();
    const scriptedHandle: typeof baseHandle = {
      ...baseHandle,
      createModel: () => ({
        chatWithTools: () => {
          turn += 1;
          if (turn === 1) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_add_3",
                  type: "function" as const,
                  function: {
                    name: "batch_manage_job_sources",
                    arguments: JSON.stringify({
                      action: "add",
                      requestSummary: "Batch undo edge-case test",
                      sources: [
                        {
                          url: "https://job-boards.greenhouse.io/Acme/",
                          label: "Acme Alias",
                        },
                        {
                          url: "https://careers.one.test/jobs",
                          label: "One Co",
                        },
                        {
                          url: "https://careers.two.test/jobs",
                          label: "Two Co",
                        },
                        {
                          url: "https://careers.three.test/jobs",
                          label: "Three Co",
                        },
                      ],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          return Promise.resolve({
            content: "Added One Co, Two Co, and Three Co; skipped Acme alias.",
            finishReason: "stop" as const,
          });
        },
      }),
    };

    const host = new AssistantSessionHost({
      repository,
      service: harness.service,
      ports,
      resolveModel: () => ({ kind: "ready", handle: scriptedHandle }),
      publish: () => undefined,
      log: () => undefined,
    });

    try {
      const sent = await host.sendMessage({
        conversationId: null,
        clientMessageId: "client_edge_1",
        text: "Add these boards",
        context: defaultContext(),
      });

      const deadline = Date.now() + 5_000;
      let reply = null;
      while (Date.now() < deadline) {
        const view = await host.readConversation({
          conversationId: sent.conversationId,
        });
        const assistantMessage = view.messages.find(
          (message) => message.role === "assistant",
        );
        if (assistantMessage && !view.activeTurn) {
          reply = assistantMessage;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      if (!reply) throw new Error("Expected assistant reply");
      const card = reply.parts.find((part) => part.type === "added_sources");
      if (card?.type !== "added_sources")
        throw new Error("Expected added_sources");

      // Alias was skipped cleanly; 3 new sites added.
      expect(card.added).toHaveLength(3);
      expect(card.skippedDuplicates).toHaveLength(1);

      // Remove row 1 individually, and simulate search metadata update on row 2.
      sites.remove(card.added[0]!.id);
      sites.record(card.added[1]!.id, {
        health: "healthy",
        lastSearchedAt: "2026-12-09T18:00:00.000Z",
      });

      // Undo batch cleanly removes rows 2 & 3 with NO false conflict on row 1.
      const undoOutcome = await host.undoChange(
        sent.conversationId,
        card.receiptId!,
      );
      expect(undoOutcome.receipt.status).toBe("undone");
      expect(undoOutcome.message).not.toContain("changed again since");
      expect(sites.counts().all).toBe(1);
    } finally {
      await host.shutdown();
      store.close();
    }
  });
});
