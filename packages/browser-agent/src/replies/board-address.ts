import {
  isOpaqueUrlSecretValue,
  isVerificationMailboxUrl,
  sanitizeRecordedUrl,
  traceSafe,
} from "@nestor/core/run-trace";
import { getDomain } from "tldts";

// A history page can be on another subdomain. Public and private
// suffixes separate unrelated tenants on shared hosting.
function registrableBoardHost(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.+$/u, "");
  if (host === "localhost" || host.endsWith(".localhost")) return null;
  return getDomain(host, { allowPrivateDomains: true });
}

export interface BoardHostScope {
  protocol: string;
  port: string;
  exactHost: string;
  baseHost: string | null;
}

export function buildBoardHostScope(boardUrl: string): BoardHostScope | null {
  const parsed = URL.parse(boardUrl);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  const exactHost = parsed.hostname.toLowerCase();
  const baseHost = registrableBoardHost(exactHost);
  return {
    protocol: parsed.protocol,
    port: parsed.port,
    exactHost,
    baseHost,
  };
}

export function isAllowedBoardUrl(
  rawUrl: string | null | undefined,
  scope: BoardHostScope | null,
): boolean {
  if (!rawUrl || !scope) return false;
  if (isVerificationMailboxUrl(rawUrl)) return false;
  const parsed = URL.parse(rawUrl);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return false;
  }
  const protocolMatches =
    parsed.protocol === scope.protocol ||
    (scope.protocol === "http:" &&
      parsed.protocol === "https:" &&
      scope.port === "" &&
      parsed.port === "");
  if (!protocolMatches || parsed.port !== scope.port) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === scope.exactHost) return true;
  if (scope.baseHost !== null) {
    return host === scope.baseHost || host.endsWith(`.${scope.baseHost}`);
  }
  return false;
}

export function sanitizeHistoryUrl(
  rawUrl: string | null | undefined,
  scope: BoardHostScope | null,
): string | null {
  if (!rawUrl || !isAllowedBoardUrl(rawUrl, scope)) return null;
  const safe = sanitizeRecordedUrl(rawUrl);
  if (!safe || isVerificationMailboxUrl(safe)) return null;
  const parsed = URL.parse(safe);
  if (!parsed) return null;
  try {
    const decodedPath = decodeURIComponent(parsed.pathname);
    if (
      decodedPath.includes("@") ||
      decodedPath.split("/").some(isOpaqueUrlSecretValue)
    ) {
      return null;
    }
  } catch {
    return null;
  }
  const entries = [...parsed.searchParams.entries()];
  let droppedParam = false;
  const kept: Array<[string, string]> = [];
  for (const [name, value] of entries) {
    if (name.includes("@") || value.includes("@")) {
      droppedParam = true;
      continue;
    }
    kept.push([name, value]);
  }
  if (droppedParam) {
    for (const key of new Set(entries.map(([name]) => name))) {
      parsed.searchParams.delete(key);
    }
    for (const [name, value] of kept) {
      parsed.searchParams.append(name, value);
    }
  }
  const candidate = parsed.toString();
  const traced = String(traceSafe(candidate));
  if (traced !== candidate) return null;
  return candidate;
}

export function resolveObservedHistoryUrl(
  rawUrl: string | null | undefined,
  scope: BoardHostScope | null,
  visitedUrls: ReadonlySet<string>,
): string | null {
  const candidate = sanitizeHistoryUrl(rawUrl, scope);
  if (!candidate) return null;
  const candidateParsed = URL.parse(candidate);
  if (!candidateParsed) return null;
  const candidateIsCleanPath =
    candidateParsed.search === "" && candidateParsed.hash === "";

  for (const seen of visitedUrls) {
    const cleanSeen = sanitizeHistoryUrl(seen, scope);
    if (!cleanSeen) continue;
    if (cleanSeen === candidate) return candidate;
    if (candidateIsCleanPath) {
      const seenParsed = URL.parse(cleanSeen);
      if (
        seenParsed &&
        seenParsed.origin === candidateParsed.origin &&
        seenParsed.pathname === candidateParsed.pathname
      ) {
        return candidate;
      }
    }
  }
  return null;
}
