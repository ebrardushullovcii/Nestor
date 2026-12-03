// A navigation label such as “Remote jobs” needs the host to identify the site.
const GENERIC_SITE_TITLE =
  /^(?:(?:open|remote|available|all|current) )*(?:jobs|roles|positions|careers|openings|vacancies|opportunities)$/iu;

/**
 * A site without a name of its own reads by what its address names: the
 * last part of its path ("…/atlas" is "Atlas"), else its host without
 * "www." and port. Generic job-board labels also use the host.
 */
export function siteDisplayName(label: string, url: string): string {
  const bare = label.trim();
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    return bare || url;
  }
  const host = parsed.hostname.replace(/^www\./u, "");
  const looksLikeAddress =
    !bare ||
    /^https?:\/\//iu.test(bare) ||
    bare.replace(/\/+$/u, "") ===
      `${parsed.host}${parsed.pathname}`.replace(/\/+$/u, "") ||
    bare === parsed.host ||
    bare === host;
  if (GENERIC_SITE_TITLE.test(bare)) return host;
  if (!looksLikeAddress) return bare;
  const segment = parsed.pathname.split("/").filter(Boolean).at(-1);
  if (segment) {
    try {
      const words = decodeURIComponent(segment).replace(/[-_]+/gu, " ").trim();
      if (GENERIC_SITE_TITLE.test(words)) return host;
      if (words && !/^\d+$/u.test(words))
        return words.charAt(0).toUpperCase() + words.slice(1);
    } catch {
      // A URL can contain an encoded path that cannot be decoded as UTF-8.
      return host;
    }
  }
  return host;
}
