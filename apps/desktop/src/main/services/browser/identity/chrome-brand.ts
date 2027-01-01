/**
 * Presents the embedded browser as the Chrome it is built from.
 *
 * Electron ships Chromium with the "Chromium" brand and an empty `window.chrome`
 * object, and overriding `User-Agent` alone without matching `Sec-CH-UA*` Client
 * Hints produces header contradictions that standard sites reject. Only browser
 * identity is adjusted: no automation flags are hidden, nothing about the device
 * is faked, and user-owned sign-in and verification flows remain untouched
 * (ADR 0017).
 */
const GOOGLE_CHROME_BRAND = "Google Chrome";

const DEFAULT_GREASE_BRAND = "Not?A_Brand";

export const DEFAULT_PACKAGING_BRANDS = new Set(["electron", "nestor"]);

function packagingBrandSet(appName?: string): Set<string> {
  const brands = new Set(DEFAULT_PACKAGING_BRANDS);
  const trimmed = appName?.trim().toLowerCase();
  if (trimmed) {
    brands.add(trimmed);
    const compact = trimmed.replace(/\s+/g, "");
    if (compact) brands.add(compact);
  }
  return brands;
}

/**
 * Ensures a `Sec-CH-UA` / `Sec-CH-UA-Full-Version-List` value carries matching
 * Chromium and Google Chrome brands with no Electron/app packaging tokens.
 */
export function withChromeBrand(
  headerValue: string,
  version: string,
  appName?: string,
): string {
  const strip = packagingBrandSet(appName);
  const parsed: Array<{ brand: string; version: string }> = [];
  const pattern = /"([^"]+)";\s*v="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(headerValue)) !== null) {
    const brand = match[1]!;
    const itemVersion = match[2]!;
    if (strip.has(brand.trim().toLowerCase())) continue;
    parsed.push({ brand, version: itemVersion });
  }

  if (parsed.length === 0) {
    const greaseVersion = version.includes(".") ? "24.0.0.0" : "24";
    return `"${DEFAULT_GREASE_BRAND}";v="${greaseVersion}", "Chromium";v="${version}", "${GOOGLE_CHROME_BRAND}";v="${version}"`;
  }

  const hasChromeAlready = parsed.some(
    (entry) => entry.brand === GOOGLE_CHROME_BRAND,
  );
  const output: string[] = [];
  let emittedChromium = false;
  let emittedChrome = false;

  for (const entry of parsed) {
    if (entry.brand === "Chromium") {
      if (!emittedChromium) {
        output.push(`"Chromium";v="${version}"`);
        emittedChromium = true;
      }
      if (!emittedChrome && !hasChromeAlready) {
        output.push(`"${GOOGLE_CHROME_BRAND}";v="${version}"`);
        emittedChrome = true;
      }
    } else if (entry.brand === GOOGLE_CHROME_BRAND) {
      if (!emittedChrome) {
        output.push(`"${GOOGLE_CHROME_BRAND}";v="${version}"`);
        emittedChrome = true;
      }
    } else {
      output.push(`"${entry.brand}";v="${entry.version}"`);
    }
  }

  if (!emittedChromium) output.push(`"Chromium";v="${version}"`);
  if (!emittedChrome) output.push(`"${GOOGLE_CHROME_BRAND}";v="${version}"`);
  return output.join(", ");
}
