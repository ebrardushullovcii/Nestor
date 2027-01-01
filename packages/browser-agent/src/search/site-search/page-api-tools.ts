import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import type { APIRequestContext, APIResponse } from "playwright";
import { describeSearchText } from "../search-observation";
import { findPostingCollections, summarizeApiBody } from "../page-api-response";
import type { SearchRun } from "./search-run";
import { recordListingRead, storePageRead } from "./run-records";
import { SEARCH_CONTEXT_PART_CHARS } from "./context-size";

const PAGE_API_RESPONSE_TIMEOUT_MS = 30_000;

/** Playwright buffers the network body during GET. Stop also ends the wait
 * for the buffered body to be transferred back to the client. */
async function readBufferedApiBody(
  response: APIResponse<unknown>,
  signal?: AbortSignal,
) {
  if (!signal) return response.text();
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  try {
    const stopped = new Promise<never>((_resolve, reject) => {
      abort = () => {
        const reason: unknown = signal.reason;
        reject(
          reason instanceof Error
            ? reason
            : new DOMException("Aborted", "AbortError"),
        );
      };
      signal.addEventListener("abort", abort, { once: true });
    });
    return await Promise.race([stopped, response.text()]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

async function readPageApi(
  request: APIRequestContext,
  url: string,
  signal?: AbortSignal,
) {
  const response = await request.get(url, {
    headers: { accept: "application/json, text/plain, text/html;q=0.8" },
    timeout: PAGE_API_RESPONSE_TIMEOUT_MS,
    maxRedirects: 0,
    ...(signal ? { signal } : {}),
  });
  try {
    const body = await readBufferedApiBody(response, signal);
    const headers = response.headers();
    return {
      body,
      ok: response.ok(),
      metadata: {
        url,
        status: response.status(),
        statusText: response.statusText(),
        contentType: headers["content-type"] ?? null,
        redirectLocation: headers.location ?? null,
      },
    };
  } finally {
    await response.dispose().catch(() => undefined);
  }
}

/** Reads a feed or data address the page itself uses. */
export function createPageApiTool(run: SearchRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "read_page_api",
        description:
          "Read a GET-only JSON, feed or text endpoint used by the current job site. This shares the browser session and returns small responses inline or a summary and lossless read_context_part handle for large ones. Use save_jobs_from_data to save listings you read here with their own URLs and complete descriptions.",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string" },
            reason: {
              type: "string",
              description:
                "What on the current page points to this endpoint and what job detail you expect it to return.",
            },
          },
          required: ["url", "reason"],
        },
      },
    },
    failureKind: "browser",
    describeError: (error) =>
      error instanceof Error && error.name === "TimeoutError"
        ? `The endpoint did not return a complete response within ${PAGE_API_RESPONSE_TIMEOUT_MS / 1000} seconds.`
        : "The page API request failed.",
    execute: async (raw, { signal }) => {
      const fetchPageApi =
        run.input.readPageApi ??
        (run.input.page
          ? (url: string, requestSignal?: AbortSignal) =>
              readPageApi(run.input.page!.context().request, url, requestSignal)
          : null);
      if (!fetchPageApi) {
        return {
          kind: "ok",
          content: "Page API reading is not available in this run.",
        };
      }
      const args = parseToolArguments(raw);
      const requested = typeof args.url === "string" ? args.url.trim() : "";
      const currentUrl =
        run.pageTools.state.observation?.url ??
        run.input.page?.url() ??
        run.config.startingUrls[0] ??
        "";
      let target: URL;
      try {
        target = new URL(requested, currentUrl);
      } catch {
        return { kind: "ok", content: "read_page_api needs a valid URL." };
      }
      if (target.protocol !== "https:" && target.protocol !== "http:") {
        return { kind: "ok", content: "Only HTTP GET endpoints can be read." };
      }
      const requestedUrl = target.href;
      const { body, ok, metadata } = await fetchPageApi(requestedUrl, signal);
      signal?.throwIfAborted();
      if (ok) recordListingRead(run, requestedUrl, body);
      const totalBytes = Buffer.byteLength(body);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        // Feeds, text and error pages use the same exact reader.
      }
      const postingCollections = ok ? findPostingCollections(parsed) : [];
      const postingGuidance = postingCollections.length
        ? "postingCollections lists JSON Pointers and counts of possible posting records. An empty pointer refers to the root. Read the records and use save_jobs_from_data for relevant postings before falling back to DOM browsing or extract_jobs. If you skip the collection, include this endpoint URL and the reason in finish.reason."
        : "";
      if (totalBytes > 32 * 1024) {
        const id = run.contextParts.store(body, SEARCH_CONTEXT_PART_CHARS);
        if (parsed !== undefined) run.apiJson.set(id, parsed);
        return {
          kind: "ok",
          content: JSON.stringify({
            ...metadata,
            totalBytes,
            totalChars: body.length,
            ...summarizeApiBody(body, parsed),
            ...(postingCollections.length ? { postingCollections } : {}),
            read_context_part: { id, offset: 0 },
            instructions: [
              postingGuidance,
              "Follow nextOffset for the exact response. In save_jobs_from_data, description may reference a JSON string in this snapshot using {id, pointer}.",
            ]
              .filter(Boolean)
              .join(" "),
          }),
          progress: ok,
        };
      }
      if (postingCollections.length) {
        return {
          kind: "ok",
          content: JSON.stringify({
            ...metadata,
            postingCollections,
            instructions: postingGuidance,
            body,
          }),
          progress: true,
        };
      }
      return {
        kind: "ok",
        content: [
          `GET ${requestedUrl} returned ${metadata.status} ${metadata.statusText}.`,
          `Content type: ${metadata.contentType ?? "not stated"}.`,
          ...(metadata.redirectLocation
            ? [`Redirect location: ${metadata.redirectLocation}`]
            : []),
          body || "The response body was empty.",
        ].join("\n"),
        progress: ok && body.length > 0,
      };
    },
  };
}

/** observe and read_text, which also say what kind of page was read. */
export function createPageReadTool(
  run: SearchRun,
  tool: AgentLoopTool,
): AgentLoopTool {
  return {
    ...tool,
    definition: {
      ...tool.definition,
      function: {
        ...tool.definition.function,
        ...(run.isSourceCheck && tool.definition.function.name === "observe"
          ? {
              description:
                "Refresh the current page observation. The landing view is already supplied at the start. When the view contains a read_context_part handle, use it to inspect any details beyond the preview.",
            }
          : {}),
        parameters: {
          ...tool.definition.function.parameters,
          properties: {
            ...tool.definition.function.parameters.properties,
            pageType: {
              type: "string",
              enum: ["search_results", "job_detail", "other"],
              description:
                "What the page you are reading shows. Mark listing and search-result reads even when all jobs are duplicates or rejected; other pages do not count as listing coverage.",
            },
          },
        },
      },
    },
    execute: async (raw, context) => {
      const outcome = await tool.execute(raw, context);
      const args = parseToolArguments(raw);
      const observation = run.pageTools.state.observation;
      if (
        outcome.kind === "ok" &&
        observation?.url &&
        ["search_results", "job_detail"].includes(String(args.pageType))
      )
        recordListingRead(run, observation.url, observation.bodyTextExcerpt);
      if (
        outcome.kind === "ok" &&
        observation?.url &&
        String(args.pageType) === "other"
      )
        run.nonListingUrls.add(observation.url);
      return tool.definition.function.name === "read_text" &&
        outcome.kind === "ok"
        ? {
            ...outcome,
            content: describeSearchText(outcome.content, (...args) =>
              storePageRead(run, ...args),
            ),
          }
        : outcome;
    },
  };
}
