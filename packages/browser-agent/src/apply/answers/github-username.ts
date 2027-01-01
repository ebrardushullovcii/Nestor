// GitHub's own pages, not accounts: github.com/orgs/… names no person.
const RESERVED = new Set([
  "about",
  "apps",
  "collections",
  "enterprise",
  "events",
  "explore",
  "features",
  "issues",
  "join",
  "login",
  "marketplace",
  "notifications",
  "orgs",
  "pricing",
  "pulls",
  "search",
  "settings",
  "sponsors",
  "topics",
  "trending",
]);

/**
 * The account a GitHub address belongs to. A repository address names its
 * owner first; `profileOnly` accepts only an address of the account itself,
 * for links that may point at someone else's repository.
 */
export function githubUsername(
  value: string | null | undefined,
  options: { profileOnly?: boolean } = {},
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(
      /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
    if (!["github.com", "www.github.com"].includes(url.hostname.toLowerCase()))
      return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const username = parts.at(0);
    if (
      !username ||
      (options.profileOnly && parts.length !== 1) ||
      RESERVED.has(username.toLowerCase()) ||
      !/^[a-z\d](?:[a-z\d-]{0,38})$/iu.test(username)
    )
      return null;
    return username;
  } catch {
    return null;
  }
}
