const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.jp",
  "co.kr",
  "co.in",
  "com.br",
  "com.mx",
  "com.sg",
  "com.hk",
  "co.za",
  "co.il",
  "com.tr",
  // Multi-tenant hosting platforms (PSL private suffixes) where sibling
  // subdomains belong to separate tenants and must never cross-match.
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "appspot.com",
  "web.app",
  "firebaseapp.com",
  "azurewebsites.net",
  "cloudfront.net",
  "amazonaws.com",
  "onrender.com",
  "fly.dev",
  "railway.app",
  "notion.site",
  "webflow.io",
  "wixsite.com",
  "wordpress.com",
  "blogspot.com",
  "myshopify.com",
  "replit.app",
  "framer.website",
]);

function registrableSiteKey(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.+$/u, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^[\d.]+$/u.test(host) ||
    host.includes(":")
  ) {
    return null;
  }
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const lastTwo = labels.slice(-2).join(".");
  if (labels.length >= 3 && MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

/**
 * True when a form mutation targets the same origin or a sibling subdomain of
 * the same registrable site (e.g. a hosted job board submitting to its sibling
 * API/boards host). Localhost and IP hosts require an exact origin match so
 * isolated local servers on different ports never cross-match.
 */
export function isSameFormSiteOrigin(
  request: URL,
  expectedOrigin: string | null | undefined,
): boolean {
  if (!expectedOrigin) return false;
  if (request.origin === expectedOrigin) return true;
  const expected = URL.parse(expectedOrigin);
  if (!expected) return false;
  if (request.protocol !== expected.protocol) return false;
  const requestSite = registrableSiteKey(request.hostname);
  const expectedSite = registrableSiteKey(expected.hostname);
  return Boolean(requestSite && expectedSite && requestSite === expectedSite);
}
