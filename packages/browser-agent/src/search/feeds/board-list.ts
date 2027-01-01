import type { ListingSearchReader } from "@nestor/contracts";
import {
  catalogMetadataIssue,
  PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
  readFailure,
} from "./feed-values";
import { parseFeedXml } from "./feed-xml";
import { type PublicBoardRule, feedRowUrl } from "./board-rule";
import { object, string } from "./feed-values";

const BOARD_LIST_CACHE_TTL_MS = 60_000;

type BoardListResponse = {
  payload: unknown;
  finalUrl: string;
  pagesRead: number;
  note?: string;
  catalogIssue?: string;
};

type BoardListCacheEntry = {
  expiresAt: number;
  response: BoardListResponse;
};

type InFlightBoardFetch = {
  promise: Promise<BoardListResponse>;
  waiters: number;
  settled: boolean;
  controller: AbortController;
};

const boardListCaches = new WeakMap<
  object,
  {
    resolved: Map<string, BoardListCacheEntry>;
    inFlight: Map<string, InFlightBoardFetch>;
  }
>();

function raceWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export function catalogIssue(
  rows: unknown[],
  data: Record<string, unknown> = {},
): string | undefined {
  const issue = catalogMetadataIssue(data, rows.length);
  if (issue) return issue;
  for (const entry of rows) {
    const row = object(entry);
    if (
      !string(row.title).trim() ||
      !(
        string(row.id).trim() ||
        typeof row.id === "number" ||
        string(row.slug).trim() ||
        string(row.friendly_id).trim() ||
        feedRowUrl(row).trim()
      ) ||
      (row.status !== undefined && typeof row.status !== "string") ||
      (row.isListed !== undefined && typeof row.isListed !== "boolean")
    )
      return "The provider returned a malformed catalog entry.";
  }
  return undefined;
}

export async function readBoardList(
  input: ListingSearchReader,
  apiUrl: string,
  adapter: PublicBoardRule,
): Promise<BoardListResponse> {
  const options = {
    signal: input.signal,
    idleTimeoutMs: PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
  };
  const { html, finalUrl } = await input.readPage(apiUrl, options);
  if (
    adapter.tenantOrigin &&
    URL.parse(finalUrl)?.origin !== new URL(apiUrl).origin
  )
    throw new Error("The public catalog redirected to another tenant.");
  const xml = adapter.xml;
  if (!xml) {
    const payload: unknown = JSON.parse(html);
    const rows = adapter.items ? object(payload)[adapter.items] : payload;
    const issue =
      adapter.items && Array.isArray(rows) && !adapter.pageSize
        ? catalogIssue(rows, object(payload))
        : undefined;
    return {
      payload,
      finalUrl,
      pagesRead: 1,
      ...(issue ? { catalogIssue: issue } : {}),
    };
  }
  const url = new URL(apiUrl);
  const rows = xml.rows(parseFeedXml(html), url);
  const issue = catalogIssue(rows);
  if (issue) throw new Error(issue);
  const result: BoardListResponse = { payload: rows, finalUrl, pagesRead: 1 };
  if (xml.alternateDescriptions && rows.some((job) => !job.lists.length)) {
    // Preserve the primary inventory and fill only missing bodies by stable ID.
    const alternate = new URL(xml.alternateDescriptions, url);
    try {
      const page = await input.readPage(alternate.href, options);
      result.pagesRead++;
      const descriptions = new Map(
        xml
          .rows(parseFeedXml(page.html), alternate)
          .map((job) => [job.id, job.lists]),
      );
      for (const job of rows) {
        if (!job.lists.length) job.lists = descriptions.get(job.id) ?? [];
      }
    } catch (error) {
      input.signal?.throwIfAborted();
      result.note = `Additional posting descriptions could not be read (${readFailure(error)}).`;
    }
  }
  return result;
}

export async function readBoardListCached(
  input: ListingSearchReader,
  apiUrl: string,
  adapter: PublicBoardRule,
): Promise<BoardListResponse> {
  let state = boardListCaches.get(input.readPage);
  if (!state) {
    state = { resolved: new Map(), inFlight: new Map() };
    boardListCaches.set(input.readPage, state);
  }
  const cacheState = state;
  const now = Date.now();
  const cached = cacheState.resolved.get(apiUrl);
  if (cached && cached.expiresAt > now) {
    return cached.response;
  }
  cacheState.resolved.delete(apiUrl);

  let pending = cacheState.inFlight.get(apiUrl);
  if (!pending) {
    const controller = new AbortController();
    const promise = readBoardList(
      { readPage: input.readPage, signal: controller.signal },
      apiUrl,
      adapter,
    )
      .then((response) => {
        if (!controller.signal.aborted && !response.catalogIssue) {
          cacheState.resolved.set(apiUrl, {
            expiresAt: Date.now() + BOARD_LIST_CACHE_TTL_MS,
            response,
          });
        }
        return response;
      })
      .finally(() => {
        entry.settled = true;
        if (cacheState.inFlight.get(apiUrl)?.promise === promise) {
          cacheState.inFlight.delete(apiUrl);
        }
      });
    // Prevent unhandled rejections when all callers abort before the fetch settles.
    promise.catch(() => undefined);
    const entry: InFlightBoardFetch = {
      promise,
      waiters: 0,
      settled: false,
      controller,
    };
    pending = entry;
    cacheState.inFlight.set(apiUrl, pending);
  }
  pending.waiters += 1;
  try {
    return await raceWithSignal(pending.promise, input.signal);
  } finally {
    pending.waiters -= 1;
    if (pending.waiters <= 0 && !pending.settled) {
      if (cacheState.inFlight.get(apiUrl) === pending) {
        cacheState.inFlight.delete(apiUrl);
      }
      pending.controller.abort();
    }
  }
}
