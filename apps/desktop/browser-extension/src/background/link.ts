// The one place background modules send events to Nestor through. The connection installs the sender once the relay
// is authenticated and removes it when the socket goes; events raised while offline are dropped, because Nestor
// resynchronises tabs itself after a reconnect.

import { eventFrame, type CompanionEvent } from "../shared/protocol"

type Sender = (frame: string) => void

let sender: Sender | undefined

export function setRelaySender(next: Sender | undefined): void {
  sender = next
}

export function relayOnline(): boolean {
  return sender !== undefined
}

export function emit(event: CompanionEvent): void {
  sender?.(eventFrame(event))
}

/** A short, safe text for an unknown error. */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error)
  return (text ?? "Unknown error").slice(0, 500)
}

/** An error that crosses the wire with a machine-readable code. */
export class CompanionError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = "CompanionError"
  }
}

/** `work`, or a rejection with `reason` once `ms` pass. */
export function withTimeout<T>(work: Promise<T>, ms: number, reason: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CompanionError(reason, "timeout")), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
