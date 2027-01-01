import { isSpecificApplyUrl, normalizeUrl } from "../../postings/urls";

type TargetUrlFingerprint = {
  host: string;
  literalSegments: string[];
};

export function buildTargetFingerprints(
  urls: readonly (string | null | undefined)[],
): TargetUrlFingerprint[] {
  const seen = new Set<string>();
  const result: TargetUrlFingerprint[] = [];
  for (const raw of urls) {
    const trimmed = raw?.trim();
    if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
    const norm = normalizeUrl(trimmed);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    const qIdx = norm.indexOf("?");
    const hIdx = norm.indexOf("#");
    const end =
      qIdx >= 0 && hIdx >= 0
        ? Math.min(qIdx, hIdx)
        : qIdx >= 0
          ? qIdx
          : hIdx >= 0
            ? hIdx
            : norm.length;
    const hostAndPath = norm.slice(0, end);
    const slash = hostAndPath.indexOf("/");
    const host = (
      slash >= 0 ? hostAndPath.slice(0, slash) : hostAndPath
    ).toLowerCase();
    if (!host) continue;
    const pathPart = slash >= 0 ? hostAndPath.slice(slash + 1) : "";
    const literalSegments = pathPart
      .split("/")
      .filter((seg) => seg.length > 0 && !seg.includes("%"))
      .map((seg) => seg.toLowerCase());
    result.push({ host, literalSegments });
  }
  return result;
}

/** Whether saved JSON may name one of these addresses; only then is it parsed. */
export function mayContainTargetUrl(
  raw: string | null,
  fingerprints: readonly TargetUrlFingerprint[],
): boolean {
  if (!raw || fingerprints.length === 0) return false;
  if (raw.includes("\\u")) return true;
  // URL parsing can decode a host, canonicalize an IP or port, and
  // map Unicode labels to ASCII. In those cases use the full matcher.
  if (raw.includes("%") || /\P{ASCII}/u.test(raw)) return true;
  const lower = raw.toLowerCase();
  for (const fp of fingerprints) {
    if (
      fp.host.includes("xn--") ||
      fp.host.includes(":") ||
      /^\d+\./u.test(fp.host)
    )
      return true;
    if (!lower.includes(fp.host)) continue;
    let allMatch = true;
    for (const seg of fp.literalSegments) {
      if (!lower.includes(seg)) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return true;
  }
  return false;
}
