// A navigation label such as “Remote jobs” needs the host to identify the site.
const GENERIC_SITE_TITLE =
  /^(?:(?:open|remote|available|all|current) )*(?:jobs|roles|positions|careers|openings|vacancies|opportunities)$/iu;

/** Use the site's address when the label merely names a page on it. */
export function siteDisplayName(label: string, url: string): string {
  const bare = label.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return bare || url;
  }
  const host = parsed.hostname.replace(/^www\./u, "");
  const pathname = parsed.pathname.replace(/\/+$/u, "");
  const addressLabel = bare
    .replace(/[?#].*$/su, "")
    .replace(/^www\./iu, "")
    .replace(/\/+$/u, "")
    .toLowerCase();
  const addressPath = pathname.toLowerCase();
  // jobSiteLabel saves only the first nonempty path segment.
  const first = addressPath.split("/").find(Boolean);
  const useAddress =
    !bare ||
    /^https?:\/\//iu.test(bare) ||
    [host, parsed.host.replace(/^www\./u, "")].some(
      (addressHost) =>
        addressLabel === addressHost ||
        addressLabel === `${addressHost}${addressPath}` ||
        (first !== undefined && addressLabel === `${addressHost}/${first}`),
    ) ||
    GENERIC_SITE_TITLE.test(bare);
  const segment = pathname.split("/").at(-1) ?? "";
  try {
    const words = decodeURIComponent(segment).replace(/[-_]+/gu, " ").trim();
    const labelWords = bare.replace(/[-_]+/gu, " ");
    if (!useAddress && labelWords.toLowerCase() !== words.toLowerCase())
      return bare;
    if (words && !/^\d+$/u.test(words) && !GENERIC_SITE_TITLE.test(words))
      return `${host}${pathname}`;
  } catch {
    // A URL can contain an encoded path that cannot be decoded as UTF-8.
    return useAddress ? host : bare;
  }
  return host;
}
