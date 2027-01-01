import { describeBrowserError } from "@nestor/contracts";

export function describeWriteFailure(error: unknown, fallback: string): string {
  return describeBrowserError(error, fallback);
}
