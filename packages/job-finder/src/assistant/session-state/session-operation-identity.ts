import { createHash } from "node:crypto";

export function hashArguments(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}
