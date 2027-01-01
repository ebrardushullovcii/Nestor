function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (part) => part.toLowerCase());
}

export function parseTerms(text: string): {
  terms: string[];
  termsLower: string[];
  key: string;
} {
  const raw = text.trim().split(/\s+/u);
  const seen = new Set<string>();
  const terms: string[] = [];
  const termsLower: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const term = raw[i]!;
    if (!term) continue;
    const lowered = asciiLower(term);
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    terms.push(term);
    termsLower.push(lowered);
  }
  const key = JSON.stringify([...termsLower].sort());
  return { terms, termsLower, key };
}

/**
 * Compiles a literal substring matcher with exact SQLite LIKE case semantics:
 * ASCII A-Z folds to a-z; all non-ASCII code units and regex metacharacters
 * match literally.
 */
export function termToExactRegex(term: string): RegExp {
  let pattern = "";
  for (let i = 0; i < term.length; i++) {
    const ch = term[i]!;
    const code = term.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      pattern += `[${ch}${String.fromCharCode(code + 32)}]`;
    } else if (code >= 97 && code <= 122) {
      pattern += `[${String.fromCharCode(code - 32)}${ch}]`;
    } else if (/[.*+?^${}()|[\]\\]/.test(ch)) {
      pattern += `\\${ch}`;
    } else {
      pattern += ch;
    }
  }
  return new RegExp(pattern);
}

export function isSupersetQuery(
  prevTermsLower: readonly string[],
  curTermsLower: readonly string[],
): boolean {
  for (let i = 0; i < prevTermsLower.length; i++) {
    const prev = prevTermsLower[i]!;
    let covered = false;
    for (let j = 0; j < curTermsLower.length; j++) {
      if (curTermsLower[j]!.includes(prev)) {
        covered = true;
        break;
      }
    }
    if (!covered) return false;
  }
  return true;
}
