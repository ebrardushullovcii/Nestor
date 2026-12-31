import { normalizeEmployerKey as normalizeContractEmployerKey } from "@nestor/contracts";

import { isSpecificApplyUrl, normalizeUrl } from "../../postings/urls";
import { sameFormEmployer } from "../../postings/employer-names";

const UNSTATED_EMPLOYER_LABELS = new Set([
  "company not stated",
  "company not stated on card",
]);

const LEGAL_ENTITY_SUFFIXES = new Set([
  "inc",
  "incorporated",
  "llc",
  "ltd",
  "limited",
  "corp",
  "corporation",
  "co",
  "company",
  "gmbh",
  "ag",
  "sa",
  "sas",
  "sarl",
  "srl",
  "bv",
  "nv",
  "plc",
  "pty",
  "ab",
  "oy",
  "as",
  "kk",
  "lp",
  "llp",
]);

/** Normalized employer key via canonical `@nestor/contracts` rules, or null when unstated/ambiguous. */
export function normalizeEmployerKey(company: string): string | null {
  const key = normalizeContractEmployerKey(company);
  if (!key || UNSTATED_EMPLOYER_LABELS.has(key)) return null;
  return key;
}

/**
 * Stricter employer identity key used for `Needs you` task sharing, saved-answer
 * isolation, and cross-host deduplication. Strips only legal-entity suffixes
 * (`Inc`, `Ltd`, `LLC`, `GmbH`, …) while preserving differentiating business
 * words (so `Acme Solutions` and `Acme Software` never collide).
 */
export function strictEmployerKey(company: string): string | null {
  if (!normalizeEmployerKey(company)) return null;
  const normalized = company
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /(?<![\p{L}\p{N}])[a-z](?:\s*\.\s*[a-z])+\.?(?![\p{L}\p{N}])/giu,
      (abbreviation) => {
        const compact = abbreviation.replace(/[.\s]/gu, "").toLowerCase();
        return LEGAL_ENTITY_SUFFIXES.has(compact) ? compact : abbreviation;
      },
    )
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!normalized) return null;
  const tokens = normalized.split(" ").filter(Boolean);
  while (tokens.length > 1 && LEGAL_ENTITY_SUFFIXES.has(tokens.at(-1)!)) {
    tokens.pop();
  }
  const key = tokens.join(" ");
  if (!key || UNSTATED_EMPLOYER_LABELS.has(key)) return null;
  return key;
}

function registrableDomain(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^www\./u, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  const tail2 = parts.slice(-2).join(".");
  if (
    /^(?:co|com|org|net|gov|edu|ac)\.[a-z]{2}$/u.test(tail2) &&
    parts.length >= 3
  ) {
    return parts.slice(-3).join(".");
  }
  return tail2;
}

interface EmployerUrlCorroboration {
  firstPartyDomains: Set<string>;
  tenantSlugs: Set<string>;
}

/**
 * Source-generic URL corroboration for an employer identity: detects whether
 * the application's job/apply URLs name the employer in a host label
 * (first-party domain or subdomain) or in the first path segment (multi-tenant
 * ATS path such as `/canonical/...` or `/openai/...`).
 */
function employerUrlCorroboration(
  urls: readonly (string | null | undefined)[],
  strictKey: string,
): EmployerUrlCorroboration {
  const firstPartyDomains = new Set<string>();
  const tenantSlugs = new Set<string>();
  const compact = strictKey.replace(/[^\p{L}\p{N}]/gu, "");
  const firstWord = strictKey.split(" ")[0] ?? "";
  if (compact.length < 3) return { firstPartyDomains, tenantSlugs };

  const matchesToken = (value: string): boolean =>
    value.length >= 3 &&
    (value.includes(compact) ||
      (firstWord.length >= 4 && value.includes(firstWord)));

  for (const raw of urls) {
    if (!raw) continue;
    let parsed: URL;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    const hostLabels = parsed.hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .split(".")
      .map((label) => label.replace(/[^\p{L}\p{N}]/gu, ""));
    const rawFirstSegment = parsed.pathname.split("/").find(Boolean) ?? "";
    const firstSegment = rawFirstSegment
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");

    if (hostLabels.some(matchesToken)) {
      firstPartyDomains.add(registrableDomain(parsed.hostname));
    }
    if (firstSegment.length >= 3 && matchesToken(firstSegment)) {
      tenantSlugs.add(firstSegment);
    }
  }
  return { firstPartyDomains, tenantSlugs };
}

function setsOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const value of a) {
    if (b.has(value)) return true;
  }
  return false;
}

function tenantSlugsCompatible(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): boolean {
  if (a.size === 0 || b.size === 0) return true;
  for (const left of a) {
    for (const right of b) {
      if (left === right || left.startsWith(right) || right.startsWith(left)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The specific posting or observed form destinations (normalized) both URL
 * sets reached, excluding generic portals, login pages, and challenge
 * interstitials. A shared form is evidence; whose form it is depends on
 * `samePostingForEmployers`.
 */
function sharedSpecificPostingTargets(
  left: readonly (string | null | undefined)[],
  right: readonly (string | null | undefined)[],
): string[] {
  const leftNorms = new Set<string>();
  for (const raw of left) {
    const trimmed = raw?.trim();
    if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
    leftNorms.add(normalizeUrl(trimmed));
  }
  const shared = new Set<string>();
  if (!leftNorms.size) return [];
  for (const raw of right) {
    const trimmed = raw?.trim();
    if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
    const norm = normalizeUrl(trimmed);
    if (leftNorms.has(norm)) shared.add(norm);
  }
  return [...shared];
}

/**
 * Two applications are on one employer's posting through the exact form they
 * share: a unique posting target, or a shared form whose employer names are
 * compatible on both sides (`sameFormEmployer`). An agency or regional intake
 * that both reached never makes Employer A's answers Employer B's.
 */
export function samePostingForEmployers(
  left: {
    urls: readonly (string | null | undefined)[];
    strictKeys: Iterable<string | null>;
  },
  right: {
    urls: readonly (string | null | undefined)[];
    strictKeys: Iterable<string | null>;
  },
): boolean {
  const shared = sharedSpecificPostingTargets(left.urls, right.urls);
  if (!shared.length) return false;
  const leftKeys = [...left.strictKeys];
  const rightKeys = [...right.strictKeys];
  const pairs = leftKeys.flatMap((a) => rightKeys.map((b) => [a, b] as const));
  return shared.some(
    (target) =>
      // An unknown side gives an empty or null pair: only a unique
      // posting target can still identify the form.
      (pairs.length === 0 && sameFormEmployer(target, null, null)) ||
      (pairs.length > 0 &&
        pairs.every(([a, b]) => sameFormEmployer(target, a, b))),
  );
}

/**
 * Checks whether a site-scoped `Needs you` question from an application can
 * safely share or reuse a task/answer owned by `target`.
 * - Same origin: rejects any conflicting strict employer key (or conflicting
 *   tenant slug on a shared ATS host).
 * - Cross origin: requires identical strict employer key PLUS URL corroboration
 *   on both sides (preventing unrelated first-party origins that share a generic
 *   or namesake company label from leaking answers across sites).
 */
export function employerIdentitiesCompatible(input: {
  /** From `samePostingForEmployers`: both reached one employer's posting
   * through the exact form they share. Earlier destinations count for exact
   * matches only. A previous host can be a board, a shared application
   * service, or an outdated address, and a form without a posting ID can
   * serve many employers. Only the current listing and apply URLs
   * corroborate a company's name. */
  samePostingUrl: boolean;
  appStrictKey: string | null;
  appUrls: readonly (string | null | undefined)[];
  appSiteOrigin: string;
  targetStrictKeys: ReadonlySet<string>;
  targetUrls: readonly (string | null | undefined)[];
  targetSiteOrigin: string;
  requireSameEmployer?: boolean;
}): boolean {
  const {
    appStrictKey,
    appUrls,
    appSiteOrigin,
    targetStrictKeys,
    targetUrls,
    targetSiteOrigin,
    requireSameEmployer = false,
  } = input;
  // Global candidate-wide questions (empty siteOrigin) are intentionally shared.
  if (!appSiteOrigin || !targetSiteOrigin) {
    return appSiteOrigin === targetSiteOrigin;
  }
  // Two applications on the same employer's posting through one exact form
  // (even when boards spell the employer differently, e.g. "Helios" vs
  // "Helios Operations Limited") are filling out the same form.
  if (input.samePostingUrl) {
    return true;
  }

  if (appSiteOrigin === targetSiteOrigin) {
    if (targetStrictKeys.size === 0) return !requireSameEmployer;
    if (!appStrictKey) return false;
    const appCorr = employerUrlCorroboration(appUrls, appStrictKey);
    if (targetStrictKeys.size === 1 && targetStrictKeys.has(appStrictKey)) {
      const targetCorr = employerUrlCorroboration(targetUrls, appStrictKey);
      return tenantSlugsCompatible(appCorr.tenantSlugs, targetCorr.tenantSlugs);
    }
    if (requireSameEmployer) return false;
    // Distinct employers sharing a single origin: if either side's URLs identify
    // a per-employer tenant/domain (multi-tenant ATS such as `/acme/...` vs
    // `/northwind/...`), keep them strictly isolated; a shared job-board form
    // with no per-employer tenant path (e.g. `jobs.example.test/0` & `/1`)
    // keeps board-wide question sharing intact.
    const appHasEmployerUrl =
      appCorr.tenantSlugs.size > 0 || appCorr.firstPartyDomains.size > 0;
    const targetHasEmployerUrl = [...targetStrictKeys].some((key) => {
      const corr = employerUrlCorroboration(targetUrls, key);
      return corr.tenantSlugs.size > 0 || corr.firstPartyDomains.size > 0;
    });
    return !appHasEmployerUrl && !targetHasEmployerUrl;
  }

  // Cross-origin sharing requires one verified strict employer key + URL corroboration.
  if (
    !appStrictKey ||
    targetStrictKeys.size !== 1 ||
    !targetStrictKeys.has(appStrictKey)
  ) {
    return false;
  }
  const appCorr = employerUrlCorroboration(appUrls, appStrictKey);
  const targetCorr = employerUrlCorroboration(targetUrls, appStrictKey);
  const appCorroborated =
    appCorr.firstPartyDomains.size > 0 || appCorr.tenantSlugs.size > 0;
  const targetCorroborated =
    targetCorr.firstPartyDomains.size > 0 || targetCorr.tenantSlugs.size > 0;
  if (!appCorroborated || !targetCorroborated) return false;

  if (appCorr.tenantSlugs.size > 0 || targetCorr.tenantSlugs.size > 0) {
    return tenantSlugsCompatible(appCorr.tenantSlugs, targetCorr.tenantSlugs);
  }
  // Both sides only matched as first-party domains (e.g. careers.acme.com vs
  // jobs.acme.com vs acme-labs.com vs acme-corp.io): require same registrable domain.
  return setsOverlap(appCorr.firstPartyDomains, targetCorr.firstPartyDomains);
}
