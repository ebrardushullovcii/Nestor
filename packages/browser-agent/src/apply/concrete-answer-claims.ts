import { preserveTechnologyTokens } from "@nestor/contracts";

const normalize = (value: string) =>
  preserveTechnologyTokens(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\bjs\b/gu, "javascript")
    .replace(/\bts\b/gu, "typescript")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const contains = (quote: string, claim: string) =>
  ` ${normalize(quote)} `.includes(` ${normalize(claim)} `);

/** A question naming one country carries its own jurisdiction across postings. */
export function explicitApplicationCountry(question: string): string | null {
  const countries = countriesIn(question);
  return countries.size === 1
    ? (countries.values().next().value ?? null)
    : null;
}

let countryNames:
  | Array<{ code: string; name: string; abbreviation: boolean }>
  | undefined;
const countryReadCache = new Map<string, readonly string[]>();
export function countriesIn(text: string): Set<string> {
  const cached = countryReadCache.get(text);
  if (cached) return new Set(cached);
  if (!countryNames) {
    countryNames = [];
    for (const locale of ["en", "de", "fr", "es", "pt"]) {
      const display = new Intl.DisplayNames([locale], { type: "region" });
      for (let a = 65; a <= 90; a++)
        for (let b = 65; b <= 90; b++) {
          const code = String.fromCharCode(a, b),
            name = display.of(code);
          if (name && name !== code) {
            const canonical = new Intl.Locale(`und-${code}`).region ?? code;
            countryNames.push({ code: canonical, name, abbreviation: false });
            if (locale === "en")
              countryNames.push({
                code: canonical,
                name: code,
                abbreviation: true,
              });
          }
        }
    }
    for (const [code, names] of Object.entries({
      US: ["US", "USA", "United States of America"],
      GB: ["UK", "Great Britain"],
      CZ: ["Czech Republic"],
      TR: ["Turkey"],
    }))
      for (const name of names)
        countryNames.push({ code, name, abbreviation: name.length <= 3 });
  }
  const result = new Set(
    countryNames
      .filter((entry) =>
        entry.abbreviation
          ? new RegExp(`\\b${entry.name}\\b`, "u").test(text)
          : contains(text, entry.name),
      )
      .map((entry) => entry.code),
  );
  if (countryReadCache.size >= 256)
    countryReadCache.delete(countryReadCache.keys().next().value ?? "");
  countryReadCache.set(text, [...result]);
  return result;
}

/** Exact country terms for a full-question allow list, including UK shorthand. */
export function countryTerms(code: string): string[] {
  countriesIn("");
  return [
    ...new Set(
      (countryNames ?? [])
        .filter((entry) => entry.code === code)
        .map((entry) => entry.name),
    ),
  ];
}
