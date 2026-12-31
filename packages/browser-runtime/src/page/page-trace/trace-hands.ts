import type { Page } from "playwright";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  hasRememberedVerificationSecrets,
  runTraceEnabled,
  traceEvent,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import {
  activeSecretWrites,
  SECRET_WRITE_ACTIONS,
  attachCurrentMailboxRedactor,
} from "./trace-privacy";
import { bindings } from "./trace-bindings";
import { tracePage } from "./capture-trace";

const sha256Of = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Records which file was attached by its name, size and fingerprint. */
function traceAttachment(page: Page, file: unknown): void {
  if (!file || typeof file !== "object") return;
  const metadata = file as Record<string, unknown>;
  const { bytes } = metadata;
  const filePath = metadata.path ?? metadata.filePath;
  let sha256: string | null = null;
  try {
    if (typeof filePath === "string") sha256 = sha256Of(readFileSync(filePath));
  } catch {
    /* Report unavailable identity. */
  }
  if (bytes instanceof Uint8Array) sha256 = sha256Of(bytes);
  const applicationKey = bindings.get(page);
  traceEvent("attachment", {
    ...(applicationKey ? { applicationKey } : {}),
    file: {
      name: metadata.name,
      mimeType: metadata.mimeType,
      size: bytes instanceof Uint8Array ? bytes.byteLength : null,
    },
    sha256,
  });
}

/** Optional recording wraps the existing mechanics, preserving values/errors. */
export function tracePageHands<T extends object>(page: Page, hands: T): T {
  if (!runTraceEnabled()) return hands;
  attachCurrentMailboxRedactor(page);
  return new Proxy(hands, {
    get(target, key, receiver) {
      const method: unknown = Reflect.get(target, key, receiver);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        attachCurrentMailboxRedactor(page);
        if (key === "uploadFile")
          setImmediate(() => traceAttachment(page, args[1]));
        const actionName = String(key);
        const isSecretWrite =
          SECRET_WRITE_ACTIONS.has(actionName) &&
          (hasRememberedVerificationSecrets() ||
            args.some(
              (arg) =>
                typeof arg === "string" && wasObservedInPrivateMailbox(arg),
            ));
        if (isSecretWrite) {
          activeSecretWrites.set(page, (activeSecretWrites.get(page) ?? 0) + 1);
        }
        const releaseSecretWrite = () => {
          if (!isSecretWrite) return;
          const remaining = (activeSecretWrites.get(page) ?? 1) - 1;
          if (remaining > 0) activeSecretWrites.set(page, remaining);
          else activeSecretWrites.delete(page);
        };
        try {
          const value: unknown = Reflect.apply(method, target, args);
          if (
            value &&
            typeof value === "object" &&
            "then" in value &&
            typeof value.then === "function"
          )
            return Promise.resolve(value).finally(() => {
              releaseSecretWrite();
              void tracePage(page, actionName);
            });
          releaseSecretWrite();
          void tracePage(page, actionName);
          return value;
        } catch (error) {
          releaseSecretWrite();
          void tracePage(page, actionName);
          throw error;
        }
      };
    },
  });
}
