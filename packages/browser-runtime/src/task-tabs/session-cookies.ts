import { createHash } from "node:crypto";
import type { Page } from "playwright";

export type BrowserContextLike = ReturnType<Page["context"]>;

export type SessionCookie = {
  name: string;
  value?: string;
  domain?: string;
  path?: string;
};

export function cookieFingerprint(
  cookies: readonly SessionCookie[],
  scope: string,
) {
  if (!cookies.length) return null;
  const entries = cookies
    .map((cookie) =>
      [
        cookie.name,
        cookie.domain ?? "",
        cookie.path ?? "",
        cookie.value ?? "",
      ].join("\0"),
    )
    .sort();
  const hash = createHash("sha256");
  hash.update(scope);
  hash.update("\0");
  for (const entry of entries) {
    hash.update(entry);
    hash.update("\n");
  }
  return hash.digest("hex");
}
