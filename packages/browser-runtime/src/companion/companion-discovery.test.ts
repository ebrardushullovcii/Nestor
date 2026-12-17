import { JSDOM } from "jsdom";
import { expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  JobPostingSchema,
  JobSearchPreferencesSchema,
  toJobSearchGoals,
  type BrowserAgentRunCheckpoint,
  type CandidateProfile,
  type JobPosting,
  type JobSearchGoals,
} from "@nestor/contracts";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { AgentDiscoveryOptions } from "../runtime-types";
import {
  createCompanionCdpPage,
  type CompanionCdpPage,
} from "./companion-cdp-page";
import { runCompanionDiscovery } from "./companion-discovery";
import type {
  CompanionCdpEvent,
  CompanionTransport,
} from "./companion-transport";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";

const TEST_PROFILE: CandidateProfile = CandidateProfileSchema.parse({
  id: "candidate_1",
  firstName: "Ada",
  lastName: "Lovelace",
  fullName: "Ada Lovelace",
  headline: "Senior Backend Engineer",
  summary: "Distributed systems engineer building TypeScript services.",
  currentLocation: "Berlin, Germany",
  yearsExperience: 7,
  email: "ada@example.test",
  skills: ["TypeScript", "Node.js", "PostgreSQL"],
  targetRoles: ["Senior Backend Engineer"],
  preferredLocations: ["Berlin", "Remote"],
  preferredWorkModes: ["remote", "hybrid"],
  baseResume: {
    id: "resume_1",
    fileName: "ada-lovelace.pdf",
    uploadedAt: "2026-12-01T10:00:00.000Z",
    storagePath: null,
    textContent: null,
    textUpdatedAt: null,
    extractionStatus: "not_started",
    lastAnalyzedAt: null,
    analysisProviderKind: null,
    analysisProviderLabel: null,
    analysisWarnings: [],
  },
  workEligibility: {
    authorizedWorkCountries: ["Germany"],
    requiresVisaSponsorship: false,
  },
});

const TEST_GOALS: JobSearchGoals = toJobSearchGoals(
  JobSearchPreferencesSchema.parse({
    targetRoles: ["Senior Backend Engineer"],
    jobFamilies: ["Backend"],
    locations: ["Berlin", "Remote"],
    excludedLocations: [],
    workModes: ["remote", "hybrid"],
    seniorityLevels: ["senior"],
    minimumSalaryUsd: null,
    targetSalaryUsd: null,
    salaryCurrency: "EUR",
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
    remoteCountsAsAnyLocation: true,
  }),
);

interface ScriptedFetchResponse {
  status: number;
  statusText: string;
  headers?: Record<string, string>;
  body: string;
  type?: "basic" | "opaqueredirect";
}

/**
 * In-memory JSDOM + fake CDP CompanionTransport: exercises the real
 * createCompanionCdpPage, CompanionTab, captureTab, visiblePageText,
 * captureImage, and dispatchPointer without launching a browser or hitting the network.
 */
async function createJsdomCompanionPage(input: {
  url: string;
  html: string;
  overrides?: Partial<CompanionTransport>;
  fetchResponses?: Record<string, ScriptedFetchResponse>;
}): Promise<{
  page: CompanionCdpPage;
  dom: JSDOM;
  fetchCalls: Array<{ url: string; init?: Record<string, unknown> }>;
  cdpMethods: string[];
}> {
  const dom = new JSDOM(input.html, {
    url: input.url,
    runScripts: "dangerously",
    pretendToBeVisual: true,
  });
  const win = dom.window as unknown as Window & typeof globalThis;
  const doc = win.document;
  const fetchCalls: Array<{ url: string; init?: Record<string, unknown> }> = [];
  const cdpMethods: string[] = [];

  Object.defineProperty(win, "innerWidth", { value: 1280, configurable: true });
  Object.defineProperty(win, "innerHeight", {
    value: 8000,
    configurable: true,
  });

  const origGetComputedStyle = win.getComputedStyle.bind(win);
  win.getComputedStyle = ((el: Element, pseudo?: string | null) =>
    pseudo
      ? ({ content: "none" } as CSSStyleDeclaration)
      : origGetComputedStyle(el)) as typeof win.getComputedStyle;

  if (typeof win.URL.parse !== "function") {
    win.URL.parse = (raw: string | URL, base?: string | URL) => {
      try {
        return new win.URL(raw, base);
      } catch {
        return null;
      }
    };
  }

  const isHidden = (el: Element): boolean => {
    for (
      let current: Element | null = el;
      current;
      current = current.parentElement
    ) {
      if (
        current.hasAttribute("hidden") ||
        current.getAttribute("aria-hidden") === "true"
      ) {
        return true;
      }
      const style = win.getComputedStyle(current);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.opacity === "0"
      ) {
        return true;
      }
    }
    return false;
  };

  const layoutIndexOf = (el: Element): number => {
    const all = Array.from(doc.querySelectorAll("*"));
    const index = all.indexOf(el);
    return index >= 0 ? index : 0;
  };

  const makeRect = (el: Element): DOMRect => {
    if (isHidden(el)) {
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    const idx = layoutIndexOf(el);
    const top = 10 + idx * 40;
    return {
      x: 10,
      y: top,
      left: 10,
      top,
      right: 210,
      bottom: top + 30,
      width: 200,
      height: 30,
      toJSON: () => ({}),
    } as DOMRect;
  };

  const sanitizeSelector = (selector: string) =>
    selector.replace(/,?\s*\[popover\]:popover-open/gu, "");
  const elementProto = win.Element.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const origQuerySelectorAll = elementProto["querySelectorAll"]!;
  win.Element.prototype.querySelectorAll = function (selector: string) {
    return origQuerySelectorAll.call(
      this,
      sanitizeSelector(selector),
    ) as NodeListOf<Element>;
  };
  const origClosest = elementProto["closest"]!;
  win.Element.prototype.closest = function (selector: string) {
    return origClosest.call(this, sanitizeSelector(selector)) as Element | null;
  };
  const origMatches = elementProto["matches"]!;
  win.Element.prototype.matches = function (selector: string) {
    return Boolean(origMatches.call(this, sanitizeSelector(selector)));
  };
  const origDocQuerySelectorAll = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = ((selector: string) =>
    origDocQuerySelectorAll(
      sanitizeSelector(selector),
    )) as typeof doc.querySelectorAll;

  (
    win.Element.prototype as unknown as { checkVisibility: () => boolean }
  ).checkVisibility = function (this: Element) {
    return !isHidden(this);
  };

  Object.defineProperty(win.HTMLSelectElement.prototype, "selectedOptions", {
    configurable: true,
    get(this: HTMLSelectElement) {
      return Array.from(this.options).filter((option) => option.selected);
    },
  });

  win.HTMLElement.prototype.getBoundingClientRect = function (this: Element) {
    return makeRect(this);
  };
  win.Element.prototype.getBoundingClientRect = function (this: Element) {
    return makeRect(this);
  };
  win.Element.prototype.getClientRects = function (this: Element) {
    const rect = makeRect(this);
    return (rect.width > 0 ? [rect] : []) as unknown as DOMRectList;
  };
  win.HTMLElement.prototype.scrollIntoView = () => undefined;
  win.Element.prototype.scrollIntoView = () => undefined;
  (
    win.Range.prototype as unknown as { getClientRects: () => DOMRect[] }
  ).getClientRects = () => [
    {
      x: 10,
      y: 10,
      left: 10,
      top: 10,
      right: 110,
      bottom: 24,
      width: 100,
      height: 14,
      toJSON: () => ({}),
    } as DOMRect,
  ];

  doc.elementFromPoint = (x: number, y: number): Element | null => {
    const all = Array.from(doc.querySelectorAll("*"));
    for (let index = all.length - 1; index >= 0; index -= 1) {
      const candidate = all[index]!;
      const rect = makeRect(candidate);
      if (
        rect.width > 0 &&
        x >= rect.left &&
        x <= rect.right &&
        y >= rect.top &&
        y <= rect.bottom
      ) {
        return candidate;
      }
    }
    return doc.body;
  };

  win.fetch = ((requestUrl: string | URL | Request, init?: RequestInit) => {
    const targetUrl =
      typeof requestUrl === "string"
        ? requestUrl
        : requestUrl instanceof URL
          ? requestUrl.href
          : requestUrl.url;
    fetchCalls.push({
      url: targetUrl,
      ...(init ? { init: { ...(init as Record<string, unknown>) } } : {}),
    });
    const scripted = input.fetchResponses?.[targetUrl];
    if (!scripted) {
      return Promise.resolve({
        ok: false,
        status: 404,
        statusText: "Not Found",
        type: "basic",
        headers: { get: () => null },
        text: () => Promise.resolve("Not Found"),
      } as unknown as Response);
    }
    const headers = new Map(
      Object.entries(scripted.headers ?? {}).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    return Promise.resolve({
      ok: scripted.status >= 200 && scripted.status < 300,
      status: scripted.status,
      statusText: scripted.statusText,
      type: scripted.type ?? "basic",
      headers: {
        get: (name: string) => headers.get(name.toLowerCase()) ?? null,
      },
      text: () => Promise.resolve(scripted.body),
    } as unknown as Response);
  }) as typeof fetch;

  const objects = new Map<string, unknown>();
  let nextObjectId = 1;
  const listeners = new Set<(event: CompanionCdpEvent) => void>();
  const noop = () => Promise.resolve();

  const transport: CompanionTransport = {
    getPinnedState: () => ({
      browserName: "Chrome",
      pinnedBrowserId: "browser-1",
      connected: true,
      profileLabel: "Work",
    }),
    createTab: vi.fn(),
    closeTab: noop,
    focusTab: noop,
    attachDebugger: noop,
    detachDebugger: noop,
    setPageStatus: noop,
    waitForNetworkQuiet: noop,
    onCdpEvent: (_id, _tab, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onTabDetached: () => () => undefined,
    onPageContinue: () => () => undefined,
    writeVerifiedTempUploadFile: vi.fn(),
    async sendCdp<T>(
      _browserId: string,
      _tabId: number,
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<T> {
      cdpMethods.push(method);
      switch (method) {
        case "Page.enable":
        case "Network.enable":
        case "Target.setAutoAttach":
        case "Emulation.setFocusEmulationEnabled":
          return {} as T;
        case "Network.getCookies":
          return { cookies: [] } as T;
        case "Page.getFrameTree":
          return {
            frameTree: {
              frame: {
                id: "frame-main",
                loaderId: "loader-1",
                url: win.location.href,
              },
            },
          } as T;
        case "DOM.getDocument":
          return { root: { backendNodeId: 1 } } as T;
        case "Page.createIsolatedWorld":
          return { executionContextId: 1 } as T;
        case "Runtime.evaluate": {
          const evaluated = win.eval(String(params.expression)) as unknown;
          if (params.returnByValue) {
            return { result: { value: evaluated } } as T;
          }
          const objectId = `obj-${nextObjectId++}`;
          objects.set(objectId, evaluated);
          return { result: { objectId } } as T;
        }
        case "Runtime.callFunctionOn": {
          const target = objects.get(String(params.objectId));
          const fn = win.eval(`(${String(params.functionDeclaration)})`) as (
            ...args: unknown[]
          ) => unknown;
          const rawArgs = Array.isArray(params.arguments)
            ? (params.arguments as Array<{
                value?: unknown;
                objectId?: string;
              }>)
            : [];
          const resolvedArgs = rawArgs.map((arg) =>
            arg.objectId ? objects.get(arg.objectId) : arg.value,
          );
          try {
            const output = await fn.apply(target, resolvedArgs);
            if (params.returnByValue) {
              return { result: { value: output } } as T;
            }
            const objectId = `obj-${nextObjectId++}`;
            objects.set(objectId, output);
            return { result: { objectId } } as T;
          } catch (error) {
            return {
              result: { value: undefined },
              exceptionDetails: {
                exception: {
                  description:
                    error instanceof Error ? error.message : String(error),
                },
              },
            } as T;
          }
        }
        case "Runtime.releaseObject":
          objects.delete(String(params.objectId));
          return {} as T;
        case "Input.dispatchMouseEvent": {
          if (params.type === "mouseReleased") {
            const x = Number(params.x);
            const y = Number(params.y);
            const target = doc.elementFromPoint(x, y);
            if (target instanceof win.HTMLElement) {
              target.click();
            }
          }
          return {} as T;
        }
        case "Input.dispatchKeyEvent":
          return {} as T;
        case "Page.startScreencast":
          for (const listener of listeners) listener({
            tabId: _tabId,
            method: "Page.screencastFrame",
            params: { data: TINY_PNG_BASE64 },
          });
          return {} as T;
        default:
          return {} as T;
      }
    },
  };

  Object.assign(transport, input.overrides);
  const page = await createCompanionCdpPage({
    transport,
    browserId: "browser-1",
    tabId: 42,
  });
  return { page, dom, fetchCalls, cdpMethods };
}

function makeBaseOptions(
  overrides: Partial<AgentDiscoveryOptions> = {},
): AgentDiscoveryOptions {
  return {
    userProfile: TEST_PROFILE,
    searchPreferences: TEST_GOALS,
    targetJobCount: 5,
    maxSteps: 12,
    startingUrls: ["https://jobs.example.test/search"],
    siteLabel: "Example Jobs",
    navigationHostnames: ["jobs.example.test"],
    ...overrides,
  };
}

function makePosting(overrides: Partial<JobPosting> = {}): JobPosting {
  return JobPostingSchema.parse({
    source: "target_site",
    sourceJobId: "job-101",
    canonicalUrl: "https://jobs.example.test/jobs/101",
    applicationUrl: "https://jobs.example.test/jobs/101/apply",
    title: "Senior Backend Engineer",
    company: "Acme Cloud",
    location: "Berlin, Germany (Remote)",
    description: "Build resilient Node.js and PostgreSQL services.",
    summary: "Senior backend role in Berlin/Remote.",
    postedAt: null,
    postedAtText: "2 days ago",
    salaryText: "EUR 95,000 - 115,000",
    workMode: ["remote"],
    applyPath: "unknown",
    easyApplyEligible: false,
    discoveredAt: "2026-12-16T12:00:00.000Z",
    ...overrides,
  });
}

test("runs multi-turn interactive search through Companion hands: observe, form controls, links, screenshot, extract_jobs, checkpoints", async () => {
  const html = `<!doctype html>
    <html>
      <head><title>Example Jobs Search</title></head>
      <body>
        <h1>Open Engineering Roles</h1>
        <form id="filters">
          <label for="q">Role keyword</label>
          <input id="q" type="text" placeholder="Search roles" />
          <label for="work-mode">Work mode</label>
          <select id="work-mode">
            <option value="all">All</option>
            <option value="remote">Remote</option>
          </select>
          <label><input id="full-time" type="checkbox" /> Full-time only</label>
          <button id="apply-filters" type="button">Apply filters</button>
        </form>
        <ul id="results">
          <li>
            <a href="https://jobs.example.test/jobs/initial">Initial Generalist Role</a>
            <span>General Corp · Munich</span>
          </li>
        </ul>
        <script>
          document.getElementById("apply-filters").addEventListener("click", () => {
            const q = document.getElementById("q").value;
            const mode = document.getElementById("work-mode").value;
            const fullTime = document.getElementById("full-time").checked;
            document.getElementById("results").innerHTML =
              '<li><a href="https://jobs.example.test/jobs/101">Senior Backend Engineer</a>' +
              '<span>Acme Cloud · ' + mode + ' · ' + q + (fullTime ? ' · Full-time' : '') + '</span></li>';
          });
        </script>
      </body>
    </html>`;

  const { page, dom, cdpMethods } = await createJsdomCompanionPage({
    url: "https://jobs.example.test/search",
    html,
  });
  const disposeSpy = vi.spyOn(page, "dispose");

  const extractCalls: Array<{
    pageText: string;
    pageUrl: string;
    pageType: string;
  }> = [];
  const checkpoints: BrowserAgentRunCheckpoint[] = [];
  const progressEvents: string[] = [];

  let turn = 0;
  let observedScreenshotDataUrl = "";
  let observedLinksJson = "";
  let observedSelectReply = "";
  let landingText = "";

  const chatWithTools = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
    (messages) => {
      turn += 1;
      if (turn === 1) {
        const landingMessage = messages.find(
          (message) =>
            message.role === "user" &&
            message.content.includes("The page you have landed on:"),
        );
        landingText = landingMessage?.content ?? "";
        return Promise.resolve({
          content: "Filter for backend remote full-time roles.",
          toolCalls: [
            {
              id: "call-type",
              type: "function",
              function: {
                name: "type",
                arguments: JSON.stringify({ ref: "c0", text: "Backend" }),
              },
            },
            {
              id: "call-select",
              type: "function",
              function: {
                name: "select",
                arguments: JSON.stringify({ ref: "c1", option: "Remote" }),
              },
            },
            {
              id: "call-checkbox",
              type: "function",
              function: {
                name: "set_checkbox",
                arguments: JSON.stringify({ ref: "c2", checked: true }),
              },
            },
          ],
        });
      }
      if (turn === 2) {
        const selectMessage = messages.find(
          (message) =>
            message.role === "tool" && message.toolCallId === "call-select",
        );
        observedSelectReply = selectMessage?.content ?? "";
        return Promise.resolve({
          content: "Apply filters now.",
          toolCalls: [
            {
              id: "call-click",
              type: "function",
              function: {
                name: "click",
                arguments: JSON.stringify({ ref: "a0" }),
              },
            },
          ],
        });
      }
      if (turn === 3) {
        return Promise.resolve({
          content: "List links and inspect the viewport screenshot.",
          toolCalls: [
            {
              id: "call-links",
              type: "function",
              function: {
                name: "list_links",
                arguments: JSON.stringify({ offset: 0 }),
              },
            },
            {
              id: "call-shot",
              type: "function",
              function: {
                name: "screenshot",
                arguments: JSON.stringify({}),
              },
            },
          ],
        });
      }
      if (turn === 4) {
        const linksMessage = messages.find(
          (message) =>
            message.role === "tool" && message.toolCallId === "call-links",
        );
        observedLinksJson = linksMessage?.content ?? "";
        const shotMessage = messages.find(
          (message) =>
            message.role === "tool" && message.toolCallId === "call-shot",
        );
        observedScreenshotDataUrl =
          shotMessage?.role === "tool"
            ? (shotMessage.images?.[0]?.dataUrl ?? "")
            : "";
        return Promise.resolve({
          content: "Extract the filtered listing.",
          toolCalls: [
            {
              id: "call-extract",
              type: "function",
              function: {
                name: "extract_jobs",
                arguments: JSON.stringify({
                  pageType: "search_results",
                  maxJobs: 10,
                }),
              },
            },
          ],
        });
      }
      return Promise.resolve({
        content: "Done searching.",
        toolCalls: [
          {
            id: "call-finish",
            type: "function",
            function: {
              name: "finish",
              arguments: JSON.stringify({
                reason: "Filtered and extracted the matching backend role.",
                coverageComplete: true,
              }),
            },
          },
        ],
      });
    },
  );

  const aiClient = {
    getStatus: () => ({
      provider: "openai",
      model: "gpt-test",
      available: true,
      modelContextWindowTokens: 128_000,
    }),
    extractJobsFromPage: vi.fn<JobFinderAiClient["extractJobsFromPage"]>(
      (input) => {
        extractCalls.push({
          pageText: input.pageText,
          pageUrl: input.pageUrl,
          pageType: input.pageType,
        });
        return Promise.resolve([makePosting()]);
      },
    ),
    chatWithTools,
  } as unknown as JobFinderAiClient;

  const result = await runCompanionDiscovery(
    "target_site",
    makeBaseOptions({
      aiClient,
      onCheckpoint: (checkpoint) => {
        checkpoints.push(checkpoint);
      },
      onProgress: (progress) => {
        progressEvents.push(`${progress.currentAction}:${progress.message}`);
      },
    }),
    page,
  );

  // Real landing observation captured headings, controls, actions, and linked text.
  expect(landingText).toContain("Open Engineering Roles");
  expect(landingText).toContain("https://jobs.example.test/jobs/initial");

  // Interactive controls updated DOM and list_links observed the new link.
  expect(observedLinksJson).toContain("https://jobs.example.test/jobs/101");
  expect(observedLinksJson).toContain("Senior Backend Engineer");

  // The painted frame came through the tab's CDP session.
  expect(observedScreenshotDataUrl).toBe(
    `data:image/png;base64,${TINY_PNG_BASE64}`,
  );
  expect(cdpMethods).toContain("Page.startScreencast");
  expect(cdpMethods).toContain("Page.stopScreencast");
  expect(cdpMethods).not.toContain("Page.captureScreenshot");

  // Extraction used options.aiClient.extractJobsFromPage with filtered linked text.
  expect(
    (dom.window.document.getElementById("work-mode") as HTMLSelectElement)
      .value,
  ).toBe("remote");
  expect(observedSelectReply).toContain('Chose "Remote"');
  expect(extractCalls).toHaveLength(1);
  expect(extractCalls[0]?.pageUrl).toBe("https://jobs.example.test/search");
  expect(extractCalls[0]?.pageText).toContain("Senior Backend Engineer");
  expect(extractCalls[0]?.pageText).toContain("remote");
  expect(extractCalls[0]?.pageText).toContain("Backend");
  expect(extractCalls[0]?.pageText).toContain("Full-time");

  // Result, checkpoints, progress, and non-disposal contract.
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.canonicalUrl).toBe(
    "https://jobs.example.test/jobs/101",
  );
  expect(result.agentMetadata?.parkedTab).toBeNull();
  expect(result.agentMetadata?.incomplete).toBe(false);
  expect(checkpoints.length).toBeGreaterThanOrEqual(1);
  expect(checkpoints.at(-1)?.collectedJobs).toHaveLength(1);
  expect(progressEvents.some((line) => line.startsWith("finish:"))).toBe(true);
  expect(disposeSpy).not.toHaveBeenCalled();
  expect(cdpMethods).not.toContain("Page.navigate");
});

test("wires host credential tools and maps parkedPageUrl into agentMetadata.parkedTab on sign-in handoff", async () => {
  const html = `<!doctype html>
    <html>
      <head><title>Sign in to Example Jobs</title></head>
      <body>
        <h1>Sign in</h1>
        <form>
          <label for="email">Email</label>
          <input id="email" name="email" type="email" />
          <label for="pw">Password</label>
          <input id="pw" name="password" type="password" />
          <button type="submit">Log in</button>
        </form>
      </body>
    </html>`;

  const { page } = await createJsdomCompanionPage({
    url: "https://jobs.example.test/login",
    html,
  });

  const prepareBrowserCredentials = vi.fn(() => Promise.resolve(true));
  const listSavedCredentials = vi.fn(() =>
    Promise.resolve({
      available: true,
      credentials: [
        {
          id: "cred-1",
          username: "ada@example.test",
          origin: "https://jobs.example.test",
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      message: null,
    }),
  );
  const fillSavedCredential = vi.fn(() => Promise.resolve(true));

  let turn = 0;
  let observedFillReply = "";
  const aiClient = {
    getStatus: () => ({
      provider: "openai",
      model: "gpt-test",
      available: true,
      modelContextWindowTokens: 64_000,
    }),
    extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
      (messages) => {
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "Try vault autofill and inspect saved logins.",
            toolCalls: [
              {
                id: "call-autofill",
                type: "function",
                function: {
                  name: "fill_saved_credentials",
                  arguments: "{}",
                },
              },
              {
                id: "call-list-logins",
                type: "function",
                function: {
                  name: "list_saved_logins",
                  arguments: "{}",
                },
              },
            ],
          });
        }
        if (turn === 2) {
          return Promise.resolve({
            content: "Fill saved password into password control.",
            toolCalls: [
              {
                id: "call-fill-login",
                type: "function",
                function: {
                  name: "fill_saved_login",
                  arguments: JSON.stringify({
                    ref: "c1",
                    credentialId: "cred-1",
                  }),
                },
              },
            ],
          });
        }
        if (turn === 3) {
          const fillMsg = messages.find(
            (message) =>
              message.role === "tool" &&
              message.toolCallId === "call-fill-login",
          );
          observedFillReply = fillMsg?.content ?? "";
        }
        return Promise.resolve({
          content: "Hand off sign-in to the person.",
          toolCalls: [
            {
              id: "call-finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Two-factor sign-in is required on Example Jobs.",
                  needsPerson: true,
                  blockedBy: "sign_in",
                }),
              },
            },
          ],
        });
      },
    ),
  } as unknown as JobFinderAiClient;

  const result = await runCompanionDiscovery(
    "target_site",
    makeBaseOptions({
      startingUrls: ["https://jobs.example.test/login"],
      aiClient,
      prepareBrowserCredentials,
      listSavedCredentials,
      fillSavedCredential,
    }),
    page,
  );

  expect(prepareBrowserCredentials).toHaveBeenCalledWith(
    "https://jobs.example.test/login",
  );
  expect(listSavedCredentials).toHaveBeenCalledWith(
    "https://jobs.example.test/login",
  );
  expect(observedFillReply).toContain("filled the password");
  expect(fillSavedCredential).toHaveBeenCalledWith({
    url: "https://jobs.example.test/login",
    credentialId: "cred-1",
    target: {
      controlIndex: 1,
      id: "pw",
      name: "password",
    },
  });
  expect(result.agentMetadata?.accessBlockerReason).toBe("auth_required");
  expect(result.agentMetadata?.parkedTab).toEqual({
    tabId: null,
    url: "https://jobs.example.test/login",
    title: "Sign in to Example Jobs",
  });
});

test("supports inventoryOnly rendered inventory without Playwright Page or chatWithTools", async () => {
  const html = `<!doctype html>
    <html>
      <head><title>Careers at Acme</title></head>
      <body>
        <main>
          <h1>Open Positions</h1>
          <article>
            <h2><a href="https://jobs.example.test/jobs/201">Staff Backend Engineer</a></h2>
            <p>Acme Cloud · Berlin, Germany · Remote · Posted 2 days ago</p>
          </article>
          <article>
            <h2><a href="https://jobs.example.test/jobs/202">Platform Engineer</a></h2>
            <p>Acme Cloud · Remote · Posted 3 days ago</p>
          </article>
        </main>
      </body>
    </html>`;

  const { page } = await createJsdomCompanionPage({
    url: "https://jobs.example.test/careers",
    html,
  });

  const checkpoints: BrowserAgentRunCheckpoint[] = [];
  const aiClient = {
    getStatus: () => ({
      provider: "openai",
      model: "gpt-test",
      available: true,
      modelContextWindowTokens: 64_000,
    }),
    extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    // Intentionally omit chatWithTools to prove compact-first inventory finishes without it.
  } as unknown as JobFinderAiClient;

  const result = await runCompanionDiscovery(
    "target_site",
    makeBaseOptions({
      startingUrls: ["https://jobs.example.test/careers"],
      inventoryOnly: true,
      aiClient,
      onCheckpoint: (checkpoint) => {
        checkpoints.push(checkpoint);
      },
    }),
    page,
  );

  expect(result.jobs.map((job) => job.canonicalUrl)).toEqual([
    "https://jobs.example.test/jobs/201",
    "https://jobs.example.test/jobs/202",
  ]);
  expect(result.agentMetadata?.steps).toBe(0);
  expect(result.agentMetadata?.incomplete).toBe(false);
  expect(checkpoints).toHaveLength(1);
  expect(checkpoints[0]?.currentUrl).toBe("https://jobs.example.test/careers");
});

test("supports read_page_api and save_jobs_from_data through Companion isolated-world fetch without network", async () => {
  const html = `<!doctype html>
    <html>
      <head><title>Jobs Board</title></head>
      <body>
        <h1>Jobs</h1>
        <p>Feed available at /api/jobs.json</p>
      </body>
    </html>`;
  const apiUrl = "https://jobs.example.test/api/jobs.json";
  const apiPayload = JSON.stringify({
    jobs: [
      {
        id: "api-301",
        url: "https://jobs.example.test/jobs/301",
        title: "Principal TypeScript Engineer",
        company: "Acme Cloud",
        location: "Remote, EU",
        description:
          "Lead TypeScript architecture, build distributed queues, and mentor engineers.",
      },
    ],
  });

  const { page, fetchCalls } = await createJsdomCompanionPage({
    url: "https://jobs.example.test/search",
    html,
    fetchResponses: {
      [apiUrl]: {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: apiPayload,
      },
    },
  });

  let turn = 0;
  let apiToolReply = "";
  const aiClient = {
    getStatus: () => ({
      provider: "openai",
      model: "gpt-test",
      available: true,
      modelContextWindowTokens: 64_000,
    }),
    extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
      (messages) => {
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "Read the site JSON endpoint.",
            toolCalls: [
              {
                id: "call-api",
                type: "function",
                function: {
                  name: "read_page_api",
                  arguments: JSON.stringify({
                    url: "/api/jobs.json",
                    reason: "Page lists /api/jobs.json feed",
                  }),
                },
              },
            ],
          });
        }
        if (turn === 2) {
          const toolMsg = messages.find(
            (message) =>
              message.role === "tool" && message.toolCallId === "call-api",
          );
          apiToolReply = toolMsg?.content ?? "";
          return Promise.resolve({
            content: "Save the job read from API JSON.",
            toolCalls: [
              {
                id: "call-save",
                type: "function",
                function: {
                  name: "save_jobs_from_data",
                  arguments: JSON.stringify({
                    jobs: [
                      {
                        canonicalUrl: "https://jobs.example.test/jobs/301",
                        title: "Principal TypeScript Engineer",
                        company: "Acme Cloud",
                        location: "Remote, EU",
                        description:
                          "Lead TypeScript architecture, build distributed queues, and mentor engineers.",
                        fullPostingText: true,
                      },
                    ],
                  }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          content: "Done.",
          toolCalls: [
            {
              id: "call-finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Saved listing from /api/jobs.json.",
                  coverageComplete: true,
                }),
              },
            },
          ],
        });
      },
    ),
  } as unknown as JobFinderAiClient;

  const result = await runCompanionDiscovery(
    "target_site",
    makeBaseOptions({ aiClient }),
    page,
  );

  expect(fetchCalls).toHaveLength(1);
  expect(fetchCalls[0]?.url).toBe(apiUrl);
  expect(fetchCalls[0]?.init).toMatchObject({
    method: "GET",
    credentials: "include",
    redirect: "manual",
  });
  expect(apiToolReply).toContain("postingCollections");
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.title).toBe("Principal TypeScript Engineer");
  expect(result.jobs[0]?.listingDetailFetch?.outcome).toBe("enriched");
});

test("detects challenge DOM elements via Companion probe and reports site_protection parkedTab", async () => {
  const html = `<!doctype html>
    <html>
      <head><title>Example Jobs</title></head>
      <body>
        <div id="challenge-form">Please complete the security check before continuing to the open engineering jobs directory.</div>
      </body>
    </html>`;

  const { page } = await createJsdomCompanionPage({
    url: "https://jobs.example.test/search",
    html,
  });

  let turn = 0;
  let botCheckWarningSeen = false;
  const aiClient = {
    getStatus: () => ({
      provider: "openai",
      model: "gpt-test",
      available: true,
      modelContextWindowTokens: 64_000,
    }),
    extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    chatWithTools: vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
      (messages) => {
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "Observe again to confirm challenge.",
            toolCalls: [
              {
                id: "call-observe",
                type: "function",
                function: {
                  name: "observe",
                  arguments: JSON.stringify({ pageType: "other" }),
                },
              },
            ],
          });
        }
        botCheckWarningSeen = messages.some(
          (message) =>
            message.role === "tool" &&
            message.content.includes(
              "This page is a bot check, seen twice in a row",
            ),
        );
        return Promise.resolve({
          content: "Hand off security check.",
          toolCalls: [
            {
              id: "call-finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason:
                    "Security challenge remained after checking the page.",
                  needsPerson: true,
                  blockedBy: "security_check",
                }),
              },
            },
          ],
        });
      },
    ),
  } as unknown as JobFinderAiClient;

  const result = await runCompanionDiscovery(
    "target_site",
    makeBaseOptions({ aiClient }),
    page,
  );

  expect(botCheckWarningSeen).toBe(true);
  expect(result.agentMetadata?.accessBlockerReason).toBe("site_protection");
  expect(result.agentMetadata?.parkedTab).toEqual({
    tabId: null,
    url: "https://jobs.example.test/search",
    title: "Example Jobs",
  });
});

test("returns missing-extractor warning when options.aiClient is absent and rethrows abort signals", async () => {
  const { page } = await createJsdomCompanionPage({
    url: "https://jobs.example.test/search",
    html: "<html><body><h1>Jobs</h1></body></html>",
  });

  const missingClientResult = await runCompanionDiscovery(
    "target_site",
    makeBaseOptions(),
    page,
  );
  expect(missingClientResult.warning).toBe(
    "No job extractor configured. Cannot run agent discovery.",
  );
  expect(missingClientResult.inventoryCompleteness).toBe("unknown");
  expect(missingClientResult.jobs).toEqual([]);

  const controller = new AbortController();
  controller.abort(new DOMException("Stopped by user", "AbortError"));
  const aiClient = {
    getStatus: () => ({
      provider: "openai",
      model: "gpt-test",
      available: true,
    }),
    extractJobsFromPage: vi.fn(() => Promise.resolve([])),
    chatWithTools: vi.fn(),
  } as unknown as JobFinderAiClient;

  await expect(
    runCompanionDiscovery(
      "target_site",
      makeBaseOptions({ aiClient, signal: controller.signal }),
      page,
    ),
  ).rejects.toThrow(/Stopped by user/u);
});

test("browser-created account tabs stay with their task, can be adopted in place and are released after search", async () => {
  const url = "https://jobs.example.test/";
  const closeTab = vi.fn().mockResolvedValue(undefined);
  const focusTab = vi.fn().mockResolvedValue(undefined);
  const off = vi.fn();
  let popup!: Parameters<NonNullable<CompanionTransport["onPopup"]>>[1];
  const { page, dom } = await createJsdomCompanionPage({
    url,
    html: "<body>Test openings</body>",
    overrides: {
      closeTab,
      focusTab,
      onPopup: (_, listen) => {
        popup = listen;
        return off;
      },
      tabPages: () =>
        Promise.resolve({
          "60": { url: url + "redirected", title: "Account" },
        }),
    },
  });
  try {
    popup(777, 55, "https://other.example.test");
    popup(42, 60, url + "account");
    popup(60, 61, url + "nested");
    popup(42, 62, url + "sign-in");
    expect((await page.readPage()).openedTabs).toEqual([
      { index: 0, url: url + "redirected", title: "Account" },
      { index: 1, url: url + "nested", title: "" },
      { index: 2, url: url + "sign-in", title: "" },
    ]);
    expect(await page.adoptOpenedTab(0)).toMatchObject({ ok: true });
    expect(page.active.id).toBe(60);
    expect((await page.adoptOpenedTab(0)).ok).toBe(false);
    expect(await page.switchTab("42")).toMatchObject({ ok: true });
    expect(focusTab).not.toHaveBeenCalled();
    await page.closeAuxiliaryTabs();
    expect((await page.readPage()).openedTabs).toEqual([]);
    popup(42, 63, url + "late");
  } finally {
    await page.dispose(true);
    dom.window.close();
  }
  expect(off).toHaveBeenCalledOnce();
  expect(closeTab.mock.calls.map((args) => args[1] as number).sort()).toEqual([
    42, 60, 61, 62, 63,
  ]);
});
