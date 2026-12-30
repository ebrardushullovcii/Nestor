import { type JobPosting } from "@nestor/contracts";

type AtsProviderHostRule = {
  provider: string;
  exact?: readonly string[];
  suffixes?: readonly string[];
  tenantDomain?: string;
};

// Metadata taxonomy only: these hosts label saved jobs with the ATS provider
// that hosted the listing. Discovery routing and workflow policy never branch
// on them.
const ATS_PROVIDER_HOST_RULES: readonly AtsProviderHostRule[] = [
  { provider: "Greenhouse", suffixes: ["greenhouse.io"] },
  { provider: "Lever", suffixes: ["lever.co"] },
  { provider: "Workday", suffixes: ["myworkdayjobs.com"] },
  { provider: "Ashby", suffixes: ["ashbyhq.com"] },
  { provider: "iCIMS", suffixes: ["icims.com", "icims.eu"] },
  { provider: "Workable", suffixes: ["workable.com"] },
  { provider: "SmartRecruiters", suffixes: ["smartrecruiters.com"] },
  { provider: "Pinpoint", suffixes: ["pinpointhq.com"] },
  { provider: "Recruitee", suffixes: ["recruitee.com"] },
  { provider: "Breezy", suffixes: ["breezy.hr"] },
  { provider: "Rippling", exact: ["ats.rippling.com"] },
  { provider: "Personio", suffixes: ["jobs.personio.de", "jobs.personio.com"] },
  { provider: "Teamtailor", suffixes: ["teamtailor.com"] },
  { provider: "BambooHR", tenantDomain: "bamboohr.com" },
];

function parseHttpUrlHostname(value: string | null): string | null {
  if (!value) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  // URL.hostname already lowercases and IDN-encodes special-scheme hosts;
  // only a trailing root dot survives parsing, so strip it explicitly.
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/u, "");
  return hostname.length > 0 ? hostname : null;
}

function matchesAtsProviderHostRule(
  hostname: string,
  rule: AtsProviderHostRule,
): boolean {
  if (rule.tenantDomain) {
    const [tenant, ...domain] = hostname.split(".");
    return (
      !!tenant &&
      tenant !== "www" &&
      /^[a-z0-9-]+$/u.test(tenant) &&
      domain.join(".") === rule.tenantDomain
    );
  }
  if (rule.exact?.includes(hostname)) {
    return true;
  }

  return (
    rule.suffixes?.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
    ) ?? false
  );
}

export function detectAtsProvider(posting: JobPosting): string | null {
  const urlCandidates = [
    posting.applicationUrl,
    posting.canonicalUrl,
    posting.employerWebsiteUrl,
  ];

  for (const value of urlCandidates) {
    const hostname = parseHttpUrlHostname(value);
    if (hostname === null) {
      continue;
    }

    const matchedRule = ATS_PROVIDER_HOST_RULES.find((rule) =>
      matchesAtsProviderHostRule(hostname, rule),
    );
    if (matchedRule) {
      return matchedRule.provider;
    }
  }

  return null;
}
