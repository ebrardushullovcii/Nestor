import { createConnectionIdleTimeout } from "@nestor/core";
import type {
  JobDiscoveryTarget,
  SourceInstructionArtifact,
  JobSource,
} from "@nestor/contracts";

/** The exact same reader runs in a worker in Electron and locally in other hosts. */
const PROVIDER_API_TIMEOUT_MS = 30_000;

/** Feed jobs converted between turns of the event loop. */
export class ProviderApiStatusError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null,
  ) {
    super(`Public provider API returned ${status}.`);
    this.name = "ProviderApiStatusError";
  }
}

function readRetryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

/**
 * What the person reads when a board's feed could not be collected. A
 * failure that passes (the network, a slow or busy board) says it is tried
 * again; `source-health` keeps those out of a source's health. A missing
 * list points at the address, which only the person can fix.
 */
export function describeProviderFailure(error: unknown): string {
  if (error instanceof ProviderApiStatusError) {
    if (error.status === 404 || error.status === 410) {
      return `No job list was found at this board's address (HTTP ${error.status}). Check the address with Edit.`;
    }
    if (error.status === 429 || error.status >= 500) {
      return `The job board answered with an error (HTTP ${error.status}); it is tried again on the next search.`;
    }
    return `The job board refused to share its job list (HTTP ${error.status}).`;
  }
  if (isAbortError(error)) {
    return "The job board did not answer in time; it is tried again on the next search.";
  }
  if (error instanceof TypeError) {
    return "The job board could not be reached; it is tried again on the next search.";
  }
  return "The job board's job list could not be read.";
}

export function waitBeforeRetry(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function readFeedBytes(
  response: Response,
  onProgress: () => void,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader)
    return typeof response.arrayBuffer === "function"
      ? new Uint8Array(await response.arrayBuffer())
      : new TextEncoder().encode(JSON.stringify(await response.json()));
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onProgress();
    chunks.push(value);
    length += value.byteLength;
  }
  const payload = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    payload.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return payload;
}

function composeAbortSignals(
  timeoutSignal: AbortSignal,
  signal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  if (!signal) {
    return {
      signal: timeoutSignal,
      cleanup: () => undefined,
    };
  }

  if (signal.aborted || timeoutSignal.aborted) {
    const controller = new AbortController();
    controller.abort();
    return {
      signal: controller.signal,
      cleanup: () => undefined,
    };
  }

  const controller = new AbortController();
  const cleanup = () => {
    signal.removeEventListener("abort", abort);
    timeoutSignal.removeEventListener("abort", abort);
  };
  const abort = () => {
    cleanup();
    controller.abort();
  };
  signal.addEventListener("abort", abort, { once: true });
  timeoutSignal.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    cleanup,
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}

export type PublicProviderFeedStatus = { httpStatus: number | undefined };

export function createFeedRequest(
  input: Pick<PublicProviderCollectionInput, "signal" | "timeoutMs">,
  publicApiUrl: string,
  status: PublicProviderFeedStatus,
) {
  // One request with its own time limit; the body is read inside it.
  return async (): Promise<Uint8Array> => {
    const timeout = createConnectionIdleTimeout(
      input.timeoutMs ?? PROVIDER_API_TIMEOUT_MS,
    );
    const composedSignal = composeAbortSignals(timeout.signal, input.signal);
    try {
      status.httpStatus = undefined;
      const response = await fetch(publicApiUrl, {
        signal: composedSignal.signal,
      });
      status.httpStatus = response.status;
      timeout.progress();
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ProviderApiStatusError(
          response.status,
          readRetryAfterMs(response.headers.get("retry-after")),
        );
      }
      return await readFeedBytes(response, timeout.progress);
    } finally {
      composedSignal.cleanup();
      timeout.cleanup();
    }
  };
}

export type PublicProviderCollectionInput = {
  target: JobDiscoveryTarget;
  artifact: Pick<SourceInstructionArtifact, "intelligence">;
  source: JobSource;
  signal?: AbortSignal;
  /** Silence that ends a request; the default suits real networks. */
  timeoutMs?: number;
  /** Discovery can consume the worker's normalized postings without a second pass. */
  prepareForDiscovery?: boolean;
};
