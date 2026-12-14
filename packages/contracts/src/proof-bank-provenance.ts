import { EMPLOYER_SUFFIXES } from "./job-finder-intelligence";
import type {
  CandidateExperience,
  CandidateProfile,
  CandidateProject,
  CandidateProofBankEntry,
} from "./profile";

export type ProofBankAttributionKind =
  | "experience"
  | "employer"
  | "project"
  | "unattributed";

export type ProofBankProvenanceSource = "saved" | "inferred" | "none";

export interface ResolvedProofBankProjectRef {
  id: string;
  name: string;
  role: string | null;
}

export interface ResolvedProofBankProvenance {
  attribution: ProofBankAttributionKind;
  /** Distinguishes saved provenance from conservatively inferred or absent links. */
  source: ProofBankProvenanceSource;
  /** True when explicitly stored on the proof entry; false when inferred or unattributed. */
  explicit: boolean;
  experienceId: string | null;
  employerName: string | null;
  roleTitle: string | null;
  startDate: string | null;
  endDate: string | null;
  isCurrent: boolean;
  projects: ResolvedProofBankProjectRef[];
  /** Human-readable provenance label naming the employer/role/project, or explicitly stating it is unattributed. */
  label: string;
  /** Optional guidance note for inferred, draft/missing-link, or unattributed entries. */
  note?: string;
}

export interface ProofBankEntryWithProvenance {
  entry: CandidateProofBankEntry;
  provenance: ResolvedProofBankProvenance;
}

export interface ModelProofBankProvenance {
  attribution: ProofBankAttributionKind;
  source: ProofBankProvenanceSource;
  label: string;
  experienceId: string | null;
  employerName: string | null;
  roleTitle: string | null;
  projects?: ResolvedProofBankProjectRef[];
  note?: string;
}

export interface ModelProofBankEntry {
  provenance: ModelProofBankProvenance;
  id: string;
  title: string;
  claim: string;
  heroMetric: string | null;
  supportingContext: string | null;
  roleFamilies: string[];
  projectIds: string[];
  linkIds: string[];
}

export type ProofBankProvenanceProfile = Pick<
  CandidateProfile,
  "proofBank" | "experiences" | "projects"
>;

export const UNATTRIBUTED_PROOF_PROVENANCE_NOTE =
  "No employer or project is linked to this proof point. Do not attribute this metric or claim to an employer unless an experience record or the original resume explicitly connects it.";

export const INFERRED_PROOF_PROVENANCE_NOTE =
  "Inferred from matching saved experience or project evidence (not explicitly saved on the proof entry). Verify against experiences or the original imported resume before attributing.";

export const MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE =
  "The linked experience record on this proof point is missing or still a draft. Do not attribute this metric or claim to another employer.";

export const MISSING_PROJECT_PROVENANCE_NOTE =
  "The linked project record on this proof point is missing. Do not attribute this metric or claim to an employer.";

const PROOF_STOP_WORDS = new Set(
  "the and for with from that this into over across through using used about more than within per to of in on by at as an a or up was were are is be been has have had its their our all new via also while after before it we he so do if my us me am being would could should there where when what which then them they each every only some such very just rather instead both same most".split(
    " ",
  ),
);

const PRESERVED_SHORT_ACRONYMS = new Set(
  "qa ai ui ux ci cd ml db go hr pr bi io os ip vm ts js py s3 c#".split(" "),
);

const IRREGULAR_STEMS: Readonly<Record<string, string>> = {
  built: "build",
  rebuilt: "rebuild",
  rewrote: "rewrit",
  rewritten: "rewrit",
  wrote: "writ",
  written: "writ",
  grew: "grow",
  grown: "grow",
  fell: "fall",
  fallen: "fall",
  rose: "ris",
  risen: "ris",
  went: "go",
  led: "lead",
  ran: "run",
  spent: "spend",
  chose: "choos",
  chosen: "choos",
  made: "mak",
  found: "find",
  caught: "catch",
  colour: "color",
  colours: "color",
  behaviour: "behavior",
  behaviours: "behavior",
  catalogue: "catalog",
  catalogues: "catalog",
};

const NON_PLURAL_S_ENDINGS = new Set([
  "aws",
  "css",
  "ios",
  "ops",
  "rps",
  "qps",
  "tps",
  "fps",
  "bps",
  "saas",
  "paas",
  "iaas",
  "redis",
  "postgres",
  "kubernetes",
  "analytics",
  "metrics",
  "logistics",
  "diagnostics",
  "process",
  "status",
  "business",
  "readiness",
  "focus",
  "campus",
  "less",
  "across",
  "progress",
  "access",
  "success",
  "analysis",
  "basis",
  "crisis",
  "chassis",
  "versus",
]);

const SPELLED_NUMBER_VALUES: Readonly<Record<string, string>> = {
  zero: "0",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  sixty: "60",
  seventy: "70",
  eighty: "80",
  ninety: "90",
};

const SPELLED_TENS_VALUES: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const SPELLED_ONES_VALUES: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};

const COMPOUND_SPELLED_NUMBER_PATTERN =
  /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s](one|two|three|four|five|six|seven|eight|nine)\b/giu;

const SPELLED_CARDINAL_PATTERN =
  /\b(zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/giu;

const ONE_WITH_UNIT_PATTERN =
  /\bone\s+(percent|picoseconds?|nanoseconds?|microseconds?|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|thousand|million|billion)\b/giu;

const HYPHENATED_UNIT_PATTERN =
  /(?<![\p{L}\p{N}])(\d+(?:\.\d+)?)-(picoseconds?|nanoseconds?|microseconds?|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|ms|sec|min|hr|wk|mo|yr|inch|inches)\b/giu;

const PROSE_RATE_PATTERN =
  /(?<![\p{L}\p{N}])(\d+(?:\.\d+)?)\s+([a-z]+)\s+(?:per|an|a)\s+(picoseconds?|nanoseconds?|microseconds?|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|sec|min|hr|wk|mo|yr)\b/giu;

const UNDER_SINGLE_UNIT_PATTERN =
  /\b(?:under|below|less\s+than)\s+(?:a|one)\s+(milliseconds?|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b/giu;

const SUB_SINGLE_UNIT_PATTERN = /\bsub[-\s]?(milliseconds?|seconds?)\b/giu;

const HALF_MAGNITUDE_PATTERN =
  /\b(?:halved|halving|halve)\b|\b(?:by|over|under|in|more\s+than|less\s+than|nearly|almost|roughly|about|around)\s+half\b|\bhalf\s+(?:of|the|as|lower|higher|faster|slower|fewer|less|more)\b/iu;

const CJK_NEGATION_PATTERN =
  /ない|なかった|ません|ませんでした|ではない|じゃない|ず(?=[、。.\s]|$)/u;

const ENGLISH_NEGATION_WORDS = new Set([
  "not",
  "never",
  "no",
  "without",
  "nobody",
  "none",
  "neither",
  "nor",
  "cannot",
]);

const UP_POLARITY_STEMS = new Set([
  "increas",
  "rais",
  "lift",
  "grow",
  "boost",
  "ris",
  "expand",
  "higher",
  "gain",
]);

const DOWN_POLARITY_STEMS = new Set([
  "decreas",
  "reduc",
  "cut",
  "lower",
  "drop",
  "fall",
  "shrink",
  "shrank",
  "halv",
  "slash",
  "fewer",
  "less",
  "down",
]);

const NON_DIRECTIONAL_IDIOM_PATTERN =
  /\b(?:up\s+to|shut\s+down|clean(?:ed|ing)?\s+up|set\s*up|sign\s+up|follow\s+up|stand\s+up|back\s+up|roll\s+up|drill\s+down|break\s+down|wind\s+down|lock\s+down|turn\s+down|step\s+down|bottom\s+up|top\s+down|end\s+to\s+end|from\s+the\s+ground\s+up)\b/giu;

const CLAUSE_SPLIT_PATTERN =
  /[.;\n]+|\b(?:while|whereas|but|versus|vs\.?)\b|(?:,\s*|\b(?:and|by|through|via|after)\s+)(?=(?:increas|decreas|reduc|cut|rais|lift|grow|grew|boost|rose|ris|fell|fall|drop|lower|higher|shrink|halv|slash)\w*\b)/giu;

const GENERIC_METRIC_MODIFIERS = new Set([
  "early",
  "earlier",
  "fast",
  "faster",
  "slow",
  "slower",
  "quick",
  "quicker",
  "total",
  "peak",
  "average",
  "avg",
  "annual",
  "annually",
  "monthly",
  "weekly",
  "daily",
]);

const UPPER_BOUND_PROSE_PATTERN =
  /\b(?:under|below|less\s+than|fewer\s+than|at\s+most|up\s+to)\s+([^\s,;.\n]+(?:\s+[^\s,;.\n]+){0,2})|\bsub[-\s]?(milliseconds?|seconds?)\b/giu;

const LOWER_BOUND_PROSE_PATTERN =
  /\b(?:over|above|more\s+than|greater\s+than|exceeding|at\s+least)\s+([^\s,;.\n]+(?:\s+[^\s,;.\n]+){0,2})/giu;

const TRANSITION_FROM_TO_PATTERN =
  /\bfrom\s+([^,;.\n]+?)\s+to\s+([^,;.\n]+)/giu;

const TRANSITION_ARROW_PATTERN =
  /([^\s,;.\n][^,;.\n]*?)\s*(?:→|->)\s*([^,;.\n]+)/gu;

const PERCENT_WORD_AFTER_NUMBER_PATTERN =
  /(?<![\p{L}\p{N}])(\d+(?:\.\d+)?)\s+percent\b/giu;

const OPERATOR_PREFIX_PATTERN = /^(<=|>=|!=|[<>≤≥≮≯≰≱=≠±+-])(.+)$/u;

const CJK_RUN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}/gu;

const EMBEDDED_LATIN_TOKEN_PATTERN =
  /(?<![\p{Script=Latin}\p{N}])[\p{Script=Latin}\p{N}+#.]{2,}(?![\p{Script=Latin}\p{N}])/gu;

function trimNullable(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Folds Latin/Greek/Cyrillic combining diacritics (U+0300–U+036F) while
 * leaving mathematical/comparison operators (`≠`, `≮`, `≯`, `≰`, `≱`),
 * superscripts/fractions (`²`, `½`), and Japanese dakuten/handakuten intact.
 */
function foldLatinDiacritics(value: string): string {
  return value
    .normalize("NFC")
    .replace(
      /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}][\u0300-\u036f]*/gu,
      (segment) =>
        segment
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/gu, "")
          .normalize("NFC"),
    );
}

/**
 * Preserves meaningful name punctuation (+, -, &, /, .) and all Unicode letters
 * so distinct legal or brand names (e.g. "A+B Systems" vs "A-B Systems",
 * "Orchid LLC" vs "Orchid Ltd") never collide, while equating equivalent accents
 * ("Café" === "Cafe") and dotted legal abbreviations ("L.L.C." === "LLC").
 */
export function normalizeProofEntityName(
  value: string | null | undefined,
): string {
  if (!value) return "";
  return foldLatinDiacritics(value)
    .replace(
      /(?<![\p{L}\p{N}])[a-z](?:\s*\.\s*[a-z])+\.?(?![\p{L}\p{N}])/giu,
      (abbr) => {
        const collapsed = abbr.replace(/[.\s]/gu, "").toLowerCase();
        return EMPLOYER_SUFFIXES.has(collapsed) ? collapsed : abbr;
      },
    )
    .toLowerCase()
    .replace(/\s*,\s*/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[.,;:!?\s]+|[.,;:!?\s]+$/gu, "")
    .trim();
}

/**
 * Unicode-aware normalization for achievement text comparison. Preserves all
 * Unicode letters/numbers (including Japanese/CJK/Cyrillic/accented Latin),
 * collapses thousand-separator commas inside numbers (`1,200` -> `1200`), and
 * preserves currency symbols (`$`, `€`, `£`, `¥`, `₹`, `₩`), comparison and
 * sign operators (`<`, `>`, `≤`, `≥`, `=`, `≠`, `±`, `~`, `≈`, `+`, `-`),
 * and metric/tech symbols (`%`, `#`, `.`).
 */
function normalizeMatchText(value: string | null | undefined): string {
  if (!value) return "";
  return foldLatinDiacritics(value)
    .replace(/\u2212/gu, "-")
    .replace(/!=/gu, "≠")
    .replace(/(?<=\d),(?=\d{3}(?!\d))/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%+#.\-$€£¥₹₩<>≤≥≮≯≰≱=≠±~≈]+/gu, " ")
    .replace(/\.+(?=\s|$)/gu, "")
    .replace(
      /(?<=[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])-(?=[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])/gu,
      " ",
    )
    .replace(/(?:^|\s)[.#]+(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function stripTrailingSilentE(stem: string): string {
  if (
    stem.length >= 4 &&
    stem.endsWith("e") &&
    !/(?:ee|oe|ye|ue)$/u.test(stem)
  ) {
    return stem.slice(0, -1);
  }
  return stem;
}

function collapseDoubledConsonant(stem: string): string {
  if (
    stem.length >= 4 &&
    stem[stem.length - 1] === stem[stem.length - 2] &&
    !/[aeioulsfz]$/u.test(stem)
  ) {
    return stem.slice(0, -1);
  }
  return stem;
}

function stemContentToken(token: string): string {
  const spelledNumber = SPELLED_NUMBER_VALUES[token];
  if (spelledNumber) return spelledNumber;
  const irregular = IRREGULAR_STEMS[token];
  if (irregular) return irregular;
  if (!/^[a-z]{4,}$/u.test(token)) return token;

  // Normalize common UK -ise/-ised/-ising spellings to US -iz before suffixing.
  const normalized = token.replace(/is(e|ed|es|ing)$/u, "iz$1");

  if (normalized.length >= 5 && normalized.endsWith("ies")) {
    return `${normalized.slice(0, -3)}y`;
  }
  if (normalized.length >= 5 && normalized.endsWith("ied")) {
    return `${normalized.slice(0, -3)}y`;
  }
  if (normalized.length >= 6 && normalized.endsWith("iest")) {
    return `${normalized.slice(0, -4)}y`;
  }
  if (
    normalized.length >= 6 &&
    normalized.endsWith("est") &&
    !/(?:test|rest|gest|uest|fest|vest|nest|best|west|latest)$/u.test(
      normalized,
    )
  ) {
    return stripTrailingSilentE(
      collapseDoubledConsonant(normalized.slice(0, -3)),
    );
  }
  if (normalized.length >= 5 && normalized.endsWith("ing")) {
    const base = normalized.slice(0, -3);
    if (base.length >= 3) {
      return stripTrailingSilentE(collapseDoubledConsonant(base));
    }
  }
  if (normalized.length >= 5 && normalized.endsWith("ed")) {
    const base = normalized.slice(0, -2);
    if (base.length >= 3) {
      return stripTrailingSilentE(collapseDoubledConsonant(base));
    }
  }
  if (
    normalized.length >= 5 &&
    /(?:ch|sh|x|z|ss)es$/u.test(normalized) &&
    !NON_PLURAL_S_ENDINGS.has(normalized)
  ) {
    return normalized.slice(0, -2);
  }
  if (
    normalized.length >= 4 &&
    normalized.endsWith("s") &&
    !NON_PLURAL_S_ENDINGS.has(normalized) &&
    !normalized.endsWith("ss") &&
    !normalized.endsWith("us") &&
    !(normalized.length >= 5 && normalized.endsWith("is"))
  ) {
    return stripTrailingSilentE(normalized.slice(0, -1));
  }
  return stripTrailingSilentE(normalized);
}

function contentTokens(value: string | null | undefined): Set<string> {
  if (!value?.trim()) return new Set();
  const metricUnified = normalizeMetricProseForMatching(value, {
    expandSpelledNumbers: true,
  }).replace(PERCENT_WORD_AFTER_NUMBER_PATTERN, "$1%");
  const normalized = normalizeMatchText(metricUnified);
  if (!normalized) return new Set();
  const tokens = new Set<string>();
  for (const token of normalized.split(" ")) {
    if (!token || PROOF_STOP_WORDS.has(token)) continue;
    const cjkRuns = token.match(CJK_RUN_PATTERN);
    if (cjkRuns) {
      for (const run of cjkRuns) {
        const chars = [...run];
        if (chars.length === 2) {
          tokens.add(run);
        } else {
          for (let i = 0; i < chars.length - 1; i += 1) {
            tokens.add(`${chars[i]!}${chars[i + 1]!}`);
          }
        }
      }
      for (const latin of token.match(EMBEDDED_LATIN_TOKEN_PATTERN) ?? []) {
        if (!PROOF_STOP_WORDS.has(latin)) {
          tokens.add(stemContentToken(latin));
        }
      }
      for (const metric of extractMetricTokens(token)) {
        tokens.add(metric);
      }
      continue;
    }
    if (
      token.length >= 3 ||
      /\d/u.test(token) ||
      PRESERVED_SHORT_ACRONYMS.has(token)
    ) {
      const cleaned = /^\d+(?:\.\d+)?\+$/u.test(token)
        ? token.slice(0, -1)
        : token;
      tokens.add(stemContentToken(cleaned));
    }
  }
  return tokens;
}

function nonMetricContentTokens(tokens: ReadonlySet<string>): Set<string> {
  const filtered = new Set<string>();
  for (const token of tokens) {
    if (/\d/u.test(token)) continue;
    filtered.add(token);
  }
  return filtered;
}

function nonPolaritySubjectTokens(
  value: string | null | undefined,
): Set<string> {
  if (!value?.trim()) return new Set();
  const cleaned = value.replace(NON_DIRECTIONAL_IDIOM_PATTERN, " ");
  const filtered = new Set<string>();
  for (const token of nonMetricContentTokens(contentTokens(cleaned))) {
    if (
      UP_POLARITY_STEMS.has(token) ||
      DOWN_POLARITY_STEMS.has(token) ||
      GENERIC_METRIC_MODIFIERS.has(token)
    ) {
      continue;
    }
    filtered.add(token);
  }
  return filtered;
}

const CURRENCY_PREFIX_ALIASES: Readonly<Record<string, string>> = {
  $: "usd",
  "€": "eur",
  "£": "gbp",
  "¥": "jpy",
  "₹": "inr",
  "₩": "krw",
  usd: "usd",
  eur: "eur",
  gbp: "gbp",
  chf: "chf",
  cad: "cad",
  aud: "aud",
  jpy: "jpy",
  inr: "inr",
  sgd: "sgd",
  sek: "sek",
  nok: "nok",
  dkk: "dkk",
  pln: "pln",
  brl: "brl",
  mxn: "mxn",
  hkd: "hkd",
  nzd: "nzd",
  krw: "krw",
  cny: "cny",
  rmb: "cny",
  dollar: "usd",
  dollars: "usd",
  euro: "eur",
  euros: "eur",
  pound: "gbp",
  pounds: "gbp",
};

const METRIC_UNIT_ALIASES: Readonly<Record<string, string>> = {
  "%": "%",
  percent: "%",
  ps: "ps",
  picosecond: "ps",
  picoseconds: "ps",
  ns: "ns",
  nanosecond: "ns",
  nanoseconds: "ns",
  us: "us",
  µs: "us",
  μs: "us",
  microsecond: "us",
  microseconds: "us",
  ms: "ms",
  millisecond: "ms",
  milliseconds: "ms",
  s: "s",
  sec: "s",
  secs: "s",
  second: "s",
  seconds: "s",
  min: "min",
  mins: "min",
  minute: "min",
  minutes: "min",
  hr: "hr",
  hrs: "hr",
  hour: "hr",
  hours: "hr",
  day: "d",
  days: "d",
  week: "wk",
  weeks: "wk",
  month: "mo",
  months: "mo",
  year: "yr",
  years: "yr",
  x: "x",
  k: "k",
  thousand: "k",
  m: "m",
  mm: "m",
  million: "m",
  b: "b",
  bn: "b",
  billion: "b",
  kb: "kb",
  mb: "mb",
  gb: "gb",
  tb: "tb",
  pb: "pb",
  eb: "eb",
  kib: "kib",
  mib: "mib",
  gib: "gib",
  tib: "tib",
  pib: "pib",
  hz: "hz",
  khz: "khz",
  mhz: "mhz",
  ghz: "ghz",
  bps: "bps",
  kbps: "kbps",
  mbps: "mbps",
  gbps: "gbps",
  tbps: "tbps",
  rps: "rps",
  qps: "qps",
  tps: "tps",
  iops: "iops",
  fps: "fps",
  rpm: "rpm",
  bpm: "bpm",
  ppm: "ppm",
  ppb: "ppb",
  ops: "ops",
  db: "db",
  kw: "kw",
  mw: "mw",
  gw: "gw",
  px: "px",
  pt: "pt",
  cm: "cm",
  km: "km",
  kg: "kg",
  mg: "mg",
  ml: "ml",
  oz: "oz",
  lb: "lb",
  lbs: "lb",
};

const KNOWN_RATE_NUMERATOR_SOURCE =
  "picoseconds?|nanoseconds?|microseconds?|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|thousand|million|billion|mm|bn|kbps|mbps|gbps|tbps|bps|iops|khz|mhz|ghz|hz|rps|qps|tps|fps|rpm|bpm|ppm|ppb|ops|kib|mib|gib|tib|pib|kb|mb|gb|tb|pb|eb|ps|ns|µs|μs|us|ms|db|kw|mw|gw|px|pt|cm|km|kg|mg|ml|oz|lbs?|x|[kmb]|s";

const KNOWN_SPACE_UNIT_SOURCE = `%|percent|${KNOWN_RATE_NUMERATOR_SOURCE}`;

const RATE_DENOMINATOR_SOURCE =
  "picoseconds?|nanoseconds?|microseconds?|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|ps|ns|µs|μs|us|ms|sec|min|hr|wk|mo|yr|s|h|d";

const CURRENCY_CODE_SOURCE =
  "usd|eur|gbp|chf|cad|aud|jpy|inr|sgd|sek|nok|dkk|pln|brl|mxn|hkd|nzd|krw|cny|rmb";

const UNAMBIGUOUS_PREFIX_OP_SOURCE = String.raw`<=|>=|!=|[<>≤≥≮≯≰≱=≠±~≈\u2212]`;
const GUARDED_PREFIX_OP_SOURCE = String.raw`(?:${UNAMBIGUOUS_PREFIX_OP_SOURCE}|(?<![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}+])[+\-])`;
const POST_CURRENCY_PREFIX_OP_SOURCE = String.raw`(?:${UNAMBIGUOUS_PREFIX_OP_SOURCE}|[+\-])`;

const METRIC_TOKEN_PATTERN = new RegExp(
  String.raw`(?:(?:(${GUARDED_PREFIX_OP_SOURCE})\s*)?(?:(?<![\p{Script=Latin}\p{N}])(${CURRENCY_CODE_SOURCE})(?:\s*(${POST_CURRENCY_PREFIX_OP_SOURCE})\s*|\s*)|([$€£¥₹₩])\s*(?:(${POST_CURRENCY_PREFIX_OP_SOURCE})\s*)?)|(${GUARDED_PREFIX_OP_SOURCE})\s*)?(?<![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}.])(\d+(?:\.\d+)?)(?:(?:\s*((?:${KNOWN_RATE_NUMERATOR_SOURCE})\s*\/\s*[a-z]+|[a-zµμ]+\s*\/\s*(?:${RATE_DENOMINATOR_SOURCE})|\/\s*(?:${RATE_DENOMINATOR_SOURCE})|${KNOWN_SPACE_UNIT_SOURCE})|([a-zµμ]+(?:\s*\/\s*[a-z]+)?))(?!\s*\/\s*[a-zµμ]|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]))?(?:\s*([$€£¥₹₩])|\s+(${CURRENCY_CODE_SOURCE}|dollars?|euros?|pounds?)(?!\s*\/\s*[a-zµμ]|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]))?`,
  "giu",
);

function normalizeMetricPrefixOp(rawOp: string): string {
  return rawOp
    .replace(/\u2212/gu, "-")
    .replace(/≤/gu, "<=")
    .replace(/≥/gu, ">=")
    .replace(/!=/gu, "≠");
}

function normalizeMetricUnit(rawUnit: string): string {
  if (!rawUnit) return "";
  if (rawUnit.includes("/")) {
    const [rawNumPart = "", rawDenPart = ""] = rawUnit.split("/");
    const numPart = rawNumPart.trim();
    const denPart = rawDenPart.trim();
    const normNum = numPart ? (METRIC_UNIT_ALIASES[numPart] ?? numPart) : "";
    const normDen =
      denPart === "h" ? "hr" : (METRIC_UNIT_ALIASES[denPart] ?? denPart);
    return `${normNum}/${normDen}`;
  }
  return METRIC_UNIT_ALIASES[rawUnit] ?? rawUnit;
}

/**
 * Extracts quantitative metric tokens while preserving every numeric figure,
 * comparison/sign operator (`<5%`, `>5%`, `+30%`, `-30%`, `−30%`, `-$2M`,
 * `+$2M`, `USD- 2M`, `USD+ 2M`, `+ 2M EUR`, `- 2M EUR`, `2,024`, `2000`),
 * currency prefixes/codes/symbols (`$2 million`, `USD 2000`, `2000€`, `2000 EUR`),
 * compound rates and SI/Greek units (`30 MB/s` and `30 MB / s` vs `30 MB`,
 * `30 ns` vs `30 µs` vs `30 ms` vs `30 s`), thousand-separated numbers
 * (`1,200` -> `1200`), and numbers adjacent to CJK characters
 * (`検索クエリを60%高速化` -> `60%`).
 */
export function extractMetricTokens(
  value: string | null | undefined,
): Set<string> {
  if (!value) return new Set();
  const prepared = foldLatinDiacritics(value)
    .replace(/(?<=\d),(?=\d{3}(?!\d))/gu, "")
    .replace(/(?<=\d),(?=\d{1,2}(?!\d))/gu, ".")
    .toLowerCase();
  const metrics = new Set<string>();
  for (const match of prepared.matchAll(METRIC_TOKEN_PATTERN)) {
    const rawOp = `${match[1] ?? ""}${match[3] ?? match[5] ?? match[6] ?? ""}`;
    const rawPrefixCurrency = match[2] ?? match[4] ?? "";
    const num = match[7] ?? "";
    let rawUnit = match[8] ?? match[9] ?? "";
    let rawSuffixCurrency = match[10] ?? match[11] ?? "";
    if (!num) continue;
    if (
      !rawPrefixCurrency &&
      !rawSuffixCurrency &&
      rawUnit &&
      CURRENCY_PREFIX_ALIASES[rawUnit]
    ) {
      rawSuffixCurrency = rawUnit;
      rawUnit = "";
    }
    const op = normalizeMetricPrefixOp(rawOp);
    const rawCurrency = rawPrefixCurrency || rawSuffixCurrency;
    const currency = rawCurrency
      ? (CURRENCY_PREFIX_ALIASES[rawCurrency] ?? rawCurrency)
      : "";
    const unit = normalizeMetricUnit(rawUnit);
    metrics.add(`${op}${currency}${num}${unit}`);
  }
  return metrics;
}

function normalizeApproxPrefix(metric: string): string {
  return metric.replace(/^[~≈]/u, "");
}

function normalizeMetricProseForMatching(
  value: string,
  options: { expandSpelledNumbers: boolean },
): string {
  let prepared = foldLatinDiacritics(value)
    .replace(HYPHENATED_UNIT_PATTERN, "$1 $2")
    .replace(PROSE_RATE_PATTERN, "$1 $2/$3");

  if (options.expandSpelledNumbers) {
    prepared = prepared
      .replace(
        COMPOUND_SPELLED_NUMBER_PATTERN,
        (_match, tensRaw: string, onesRaw: string) => {
          const tens = SPELLED_TENS_VALUES[tensRaw.toLowerCase()];
          const ones = SPELLED_ONES_VALUES[onesRaw.toLowerCase()];
          return tens !== undefined && ones !== undefined
            ? String(tens + ones)
            : _match;
        },
      )
      .replace(ONE_WITH_UNIT_PATTERN, (_match, unit: string) => `1 ${unit}`)
      .replace(SPELLED_CARDINAL_PATTERN, (word) => {
        return SPELLED_NUMBER_VALUES[word.toLowerCase()] ?? word;
      });
  }

  return prepared;
}

/**
 * Extracts quantitative metrics for deterministic proof grounding.
 * Strict mathematical operators (`+`, `-`, `<`, `>`, `<=`, `>=`, `=`, `≠`, `±`),
 * units, rates, and currencies are always preserved verbatim. Only approximate
 * tilde markers (`~` / `≈`), hyphenated duration units (`2-hour` <-> `2 hours`),
 * spelled-out quantities (`two hours` <-> `2 hours`, `four weeks` <-> `4 weeks`),
 * and exact lexical equivalents (`half`/`halved` -> `50%`, `under a second` -> `1s`)
 * are bridged during provenance comparison.
 */
function extractMatchMetrics(
  value: string | null | undefined,
  mode: "required" | "groundable",
): Set<string> {
  if (!value?.trim()) return new Set();
  const metrics = new Set<string>();
  const addFrom = (text: string) => {
    for (const metric of extractMetricTokens(text)) {
      metrics.add(normalizeApproxPrefix(metric));
    }
  };

  const expanded = normalizeMetricProseForMatching(value, {
    expandSpelledNumbers: true,
  });
  addFrom(expanded);

  for (const match of value.matchAll(UNDER_SINGLE_UNIT_PATTERN)) {
    const unit = normalizeMetricUnit((match[1] ?? "").toLowerCase());
    if (unit) {
      metrics.add(`1${unit}`);
      if (mode === "groundable") {
        metrics.add(`<1${unit}`);
      }
    }
  }
  for (const match of value.matchAll(SUB_SINGLE_UNIT_PATTERN)) {
    const unit = normalizeMetricUnit((match[1] ?? "").toLowerCase());
    if (unit) {
      metrics.add(`1${unit}`);
      if (mode === "groundable") {
        metrics.add(`<1${unit}`);
      }
    }
  }
  if (HALF_MAGNITUDE_PATTERN.test(value)) {
    metrics.add("50%");
  }

  return metrics;
}

function extractNegationTargets(value: string): Set<string>[] {
  const groups: Set<string>[] = [];
  const clauses = foldLatinDiacritics(value)
    .replace(/[\u2018\u2019\u02bc]/gu, "'")
    .toLowerCase()
    .split(/[.;,\n]+|\b(?:and|but|while|whereas|so|which|that)\b/iu);

  for (const clause of clauses) {
    const words = clause.match(/[\p{L}\p{N}]+(?:'[a-z]+)?/gu) ?? [];
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index]!;
      const isFailedTo =
        (word === "failed" || word === "unable") && words[index + 1] === "to";
      const isNegWord =
        ENGLISH_NEGATION_WORDS.has(word) || word.endsWith("n't") || isFailedTo;
      if (!isNegWord) continue;

      const targets = new Set<string>();
      const start = isFailedTo ? index + 2 : index + 1;
      for (
        let cursor = start;
        cursor < words.length && targets.size < 2;
        cursor += 1
      ) {
        const nextWord = words[cursor]!;
        if (
          PROOF_STOP_WORDS.has(nextWord) ||
          ENGLISH_NEGATION_WORDS.has(nextWord) ||
          nextWord === "did" ||
          nextWord === "does" ||
          nextWord === "any" ||
          nextWord === "anyone" ||
          nextWord === "else"
        ) {
          continue;
        }
        const stem = stemContentToken(nextWord);
        if (stem.length >= 2) {
          targets.add(stem);
        }
      }
      if (targets.size > 0) {
        groups.push(targets);
      }
    }
  }

  return groups;
}

function setsIntersect(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  for (const item of left) {
    if (right.has(item)) return true;
  }
  return false;
}

function setContainsAll(
  superset: ReadonlySet<string>,
  subset: ReadonlySet<string>,
): boolean {
  for (const item of subset) {
    if (!superset.has(item)) return false;
  }
  return true;
}

function hasNegationConflict(
  proofText: string,
  savedText: string,
  analysis: ProofAnalysis,
): boolean {
  if (!proofText.trim() || !savedText.trim()) return false;

  const proofHasCjk = CJK_RUN_PATTERN.test(proofText);
  CJK_RUN_PATTERN.lastIndex = 0;
  const savedHasCjk = CJK_RUN_PATTERN.test(savedText);
  CJK_RUN_PATTERN.lastIndex = 0;
  if (proofHasCjk && savedHasCjk) {
    const proofCjkNeg = CJK_NEGATION_PATTERN.test(proofText);
    const savedCjkNeg = CJK_NEGATION_PATTERN.test(savedText);
    if (proofCjkNeg !== savedCjkNeg) return true;
  } else if (proofHasCjk && CJK_NEGATION_PATTERN.test(proofText)) {
    return true;
  }

  const proofNegs = analysis.negations(proofText);
  const savedNegs = analysis.negations(savedText);
  const proofStems = analysis.tokens(proofText);

  // Proof introduces a negation whose full target group is not negated in the saved text.
  for (const proofTargets of proofNegs) {
    const matchedInSaved = savedNegs.some((savedTargets) =>
      setContainsAll(savedTargets, proofTargets),
    );
    if (!matchedInSaved) return true;
  }

  // Saved text negates an action/concept that appears affirmatively in the proof.
  for (const savedTargets of savedNegs) {
    if (!setsIntersect(savedTargets, proofStems)) continue;
    const matchedInProof = proofNegs.some((proofTargets) =>
      setsIntersect(savedTargets, proofTargets),
    );
    if (!matchedInProof) return true;
  }

  return false;
}

function hasScopedNegationConflict(
  proofFieldText: string,
  spanUnits: readonly UnitEvidence[],
  allUnits: readonly UnitEvidence[],
  analysis: ProofAnalysis,
): boolean {
  if (!proofFieldText.trim()) return false;
  const fieldTokens = analysis.tokens(proofFieldText);
  const allSavedText = allUnits.map((unit) => unit.text).join(" ");

  const fieldHasCjk = CJK_RUN_PATTERN.test(proofFieldText);
  CJK_RUN_PATTERN.lastIndex = 0;
  if (fieldHasCjk && CJK_NEGATION_PATTERN.test(proofFieldText)) {
    const allSavedHasCjkNeg = CJK_NEGATION_PATTERN.test(allSavedText);
    if (!allSavedHasCjkNeg) {
      return true;
    }
  }

  // Direction 1: any negation introduced by the proof field must be backed by
  // a matching negation in some saved unit of the candidate.
  const fieldNegs = analysis.negations(proofFieldText);
  if (fieldNegs.length > 0) {
    const allSavedNegs = analysis.negations(allSavedText);
    for (const proofTargets of fieldNegs) {
      const matchedInSaved = allSavedNegs.some((savedTargets) =>
        setContainsAll(savedTargets, proofTargets),
      );
      if (!matchedInSaved) return true;
    }
  }

  // Direction 2: a saved negation only conflicts if it belongs to the matched
  // span or to a saved unit that shares >= 2 content tokens with this field.
  const spanSet = new Set(spanUnits);
  for (const unit of allUnits) {
    if (!spanSet.has(unit) && countSharedTokens(fieldTokens, unit.tokens) < 2) {
      continue;
    }
    const unitNegs = analysis.negations(unit.text);
    for (const savedTargets of unitNegs) {
      if (!setsIntersect(savedTargets, fieldTokens)) continue;
      const matchedInField = fieldNegs.some((proofTargets) =>
        setsIntersect(savedTargets, proofTargets),
      );
      if (!matchedInField) return true;
    }
  }

  return false;
}

interface ParsedClause {
  polarity: "up" | "down" | null;
  nonPolarityTokens: Set<string>;
  nonMetricTokens: Set<string>;
  metrics: Set<string>;
  groundableMetrics: Set<string>;
}

interface EvidenceTerms {
  tokens(text: string): Set<string>;
  requiredMetrics(text: string): Set<string>;
  groundableMetrics(text: string): Set<string>;
}

function parseClauses(text: string, terms: EvidenceTerms): ParsedClause[] {
  const result: ParsedClause[] = [];
  for (const rawClause of text.split(CLAUSE_SPLIT_PATTERN)) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const cleanedForPolarity = clause.replace(
      NON_DIRECTIONAL_IDIOM_PATTERN,
      " ",
    );
    const allTokens = terms.tokens(cleanedForPolarity);
    let hasUp = false;
    let hasDown = false;
    const nonPolarityTokens = new Set<string>();

    for (const token of allTokens) {
      if (UP_POLARITY_STEMS.has(token)) {
        hasUp = true;
      } else if (DOWN_POLARITY_STEMS.has(token)) {
        hasDown = true;
      } else {
        nonPolarityTokens.add(token);
      }
    }

    const polarity: "up" | "down" | null =
      hasUp && !hasDown ? "up" : hasDown && !hasUp ? "down" : null;
    const nonMetricTokens = new Set<string>();
    for (const token of nonPolarityTokens) {
      if (!/\d/u.test(token)) {
        nonMetricTokens.add(token);
      }
    }

    result.push({
      polarity,
      nonPolarityTokens,
      nonMetricTokens,
      metrics: terms.requiredMetrics(clause),
      groundableMetrics: terms.groundableMetrics(clause),
    });
  }
  return result;
}

function extractOrderedMetricList(text: string): string[] {
  const expanded = normalizeMetricProseForMatching(text, {
    expandSpelledNumbers: true,
  });
  return [...extractMetricTokens(expanded)].map(normalizeApproxPrefix);
}

function extractMetricTransitions(text: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const pattern of [
    TRANSITION_FROM_TO_PATTERN,
    TRANSITION_ARROW_PATTERN,
  ]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const leftMetrics = extractOrderedMetricList(match[1] ?? "");
      const rightMetrics = extractOrderedMetricList(match[2] ?? "");
      const fromMetric = leftMetrics[leftMetrics.length - 1];
      const toMetric = rightMetrics[0];
      if (fromMetric && toMetric && fromMetric !== toMetric) {
        pairs.push([fromMetric, toMetric]);
      }
    }
  }
  return pairs;
}

function hasMetricTransitionConflict(
  proofText: string,
  savedText: string,
  analysis: ProofAnalysis,
): boolean {
  const proofTransitions = analysis.transitions(proofText);
  if (proofTransitions.length === 0) return false;
  const savedTransitions = analysis.transitions(savedText);
  if (savedTransitions.length === 0) return false;

  for (const [fromMetric, toMetric] of proofTransitions) {
    const hasForward = savedTransitions.some(
      ([savedFrom, savedTo]) =>
        savedFrom === fromMetric && savedTo === toMetric,
    );
    if (hasForward) continue;
    const hasReversed = savedTransitions.some(
      ([savedFrom, savedTo]) =>
        savedFrom === toMetric && savedTo === fromMetric,
    );
    if (hasReversed) return true;
  }
  return false;
}

function extractProseBounds(
  text: string,
): { bound: "upper" | "lower"; metric: string }[] {
  const bounds: { bound: "upper" | "lower"; metric: string }[] = [];
  UPPER_BOUND_PROSE_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(UPPER_BOUND_PROSE_PATTERN)) {
    if (match[2]) {
      const unit = normalizeMetricUnit(match[2].toLowerCase());
      if (unit) bounds.push({ bound: "upper", metric: `1${unit}` });
      continue;
    }
    const snippet = match[1] ?? "";
    const firstMetric = [...extractMatchMetrics(snippet, "required")][0];
    if (firstMetric) {
      bounds.push({ bound: "upper", metric: firstMetric });
    } else if (
      /^(?:a|one)\s+(milliseconds?|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b/iu.test(
        snippet,
      )
    ) {
      const unitMatch = /^(?:a|one)\s+([a-z]+)/iu.exec(snippet);
      const unit = normalizeMetricUnit((unitMatch?.[1] ?? "").toLowerCase());
      if (unit) bounds.push({ bound: "upper", metric: `1${unit}` });
    }
  }
  LOWER_BOUND_PROSE_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(LOWER_BOUND_PROSE_PATTERN)) {
    const snippet = match[1] ?? "";
    const firstMetric = [...extractMatchMetrics(snippet, "required")][0];
    if (firstMetric) {
      bounds.push({ bound: "lower", metric: firstMetric });
    } else if (/^half\b/iu.test(snippet)) {
      bounds.push({ bound: "lower", metric: "50%" });
    }
  }
  return bounds;
}

function hasProseBoundConflict(
  proofText: string,
  savedText: string,
  analysis: ProofAnalysis,
): boolean {
  const proofBounds = analysis.bounds(proofText);
  if (proofBounds.length === 0) return false;
  const savedBounds = analysis.bounds(savedText);
  if (savedBounds.length === 0) return false;

  for (const { bound, metric } of proofBounds) {
    const hasSame = savedBounds.some(
      (saved) => saved.metric === metric && saved.bound === bound,
    );
    if (hasSame) continue;
    const hasOpposite = savedBounds.some(
      (saved) => saved.metric === metric && saved.bound !== bound,
    );
    if (hasOpposite) return true;
  }
  return false;
}

function countSharedTokens(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): number {
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  return shared;
}

function splitOperatorMetric(
  metric: string,
): { op: string; magnitude: string } | null {
  const match = OPERATOR_PREFIX_PATTERN.exec(metric);
  if (!match) return null;
  return { op: match[1]!, magnitude: match[2]! };
}

function hasPolarityOrClauseMetricConflict(
  proofText: string,
  savedUnits: readonly string[],
  analysis: ProofAnalysis,
): boolean {
  if (!proofText.trim() || savedUnits.length === 0) return false;
  const savedCombined = savedUnits.join(" ");
  if (hasMetricTransitionConflict(proofText, savedCombined, analysis))
    return true;
  if (hasProseBoundConflict(proofText, savedCombined, analysis)) return true;

  const proofClauses = analysis.clauses(proofText);
  if (proofClauses.length === 0) return false;

  const savedClauses: ParsedClause[] = [];
  for (const unit of savedUnits) {
    savedClauses.push(...analysis.clauses(unit));
  }
  if (savedClauses.length === 0) return false;

  for (const proofClause of proofClauses) {
    // 1. Clause-level directional polarity conflict (e.g. "margin rose by $2M" vs "margin fell by $2M").
    if (proofClause.polarity && proofClause.nonPolarityTokens.size >= 2) {
      let bestOverlap = 0;
      let bestHasSame = false;
      let bestHasOpposite = false;

      for (const savedClause of savedClauses) {
        if (!savedClause.polarity) continue;
        const overlap = countSharedTokens(
          proofClause.nonPolarityTokens,
          savedClause.nonPolarityTokens,
        );
        if (overlap < 2) continue;
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestHasSame = savedClause.polarity === proofClause.polarity;
          bestHasOpposite = savedClause.polarity !== proofClause.polarity;
        } else if (overlap === bestOverlap) {
          if (savedClause.polarity === proofClause.polarity) bestHasSame = true;
          if (savedClause.polarity !== proofClause.polarity) {
            bestHasOpposite = true;
          }
        }
      }

      if (bestHasOpposite && !bestHasSame) {
        return true;
      }
    }

    // 2. Clause-level signed/operator metric binding conflict (e.g. "Checkout margin +$2M" vs "Checkout margin -$2M").
    const proofOpMetrics = [...proofClause.metrics]
      .map(splitOperatorMetric)
      .filter(
        (parsed): parsed is { op: string; magnitude: string } =>
          parsed !== null,
      );
    if (proofOpMetrics.length > 0 && proofClause.nonMetricTokens.size > 0) {
      let bestSubjectOverlap = 0;
      let matchingSavedClauses: ParsedClause[] = [];

      for (const savedClause of savedClauses) {
        const overlap = countSharedTokens(
          proofClause.nonMetricTokens,
          savedClause.nonMetricTokens,
        );
        if (overlap === 0) continue;
        if (overlap > bestSubjectOverlap) {
          bestSubjectOverlap = overlap;
          matchingSavedClauses = [savedClause];
        } else if (overlap === bestSubjectOverlap) {
          matchingSavedClauses.push(savedClause);
        }
      }

      if (matchingSavedClauses.length > 0) {
        for (const { op, magnitude } of proofOpMetrics) {
          const exactToken = `${op}${magnitude}`;
          const anyExact = matchingSavedClauses.some((sc) =>
            sc.groundableMetrics.has(exactToken),
          );
          if (anyExact) continue;
          const anyConflictingSameMagnitude = matchingSavedClauses.some((sc) =>
            [...sc.metrics].some((savedMetric) => {
              const savedParsed = splitOperatorMetric(savedMetric);
              return (
                (savedParsed !== null &&
                  savedParsed.magnitude === magnitude &&
                  savedParsed.op !== op) ||
                savedMetric === magnitude
              );
            }),
          );
          if (anyConflictingSameMagnitude) {
            return true;
          }
        }
      }
    }

    // 3. Clause-level metric-subject swap conflict (e.g. swapping 30% and 20% between two subjects).
    if (proofClause.metrics.size > 0 && proofClause.nonMetricTokens.size >= 2) {
      const hasOverlappingSavedMetricClause = savedClauses.some(
        (savedClause) =>
          savedClause.groundableMetrics.size > 0 &&
          countSharedTokens(
            proofClause.nonMetricTokens,
            savedClause.nonMetricTokens,
          ) >= 2,
      );

      if (hasOverlappingSavedMetricClause) {
        for (const metric of proofClause.metrics) {
          const metricOwningClauses = savedClauses.filter((sc) =>
            sc.groundableMetrics.has(metric),
          );
          if (metricOwningClauses.length === 0) continue;
          const anyOwningClauseOverlaps = metricOwningClauses.some(
            (sc) =>
              countSharedTokens(
                proofClause.nonMetricTokens,
                sc.nonMetricTokens,
              ) >= 2,
          );
          if (!anyOwningClauseOverlaps) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function textMentionsNormalizedEntity(
  normalizedText: string,
  normalizedEntity: string,
): boolean {
  if (!normalizedText || !normalizedEntity) return false;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(normalizedEntity)}(?![\\p{L}\\p{N}])`,
    "iu",
  );
  return pattern.test(normalizedText);
}

function textMentionsExactCaseEntity(
  rawText: string,
  rawEntity: string,
): boolean {
  if (!rawText || !rawEntity) return false;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(rawEntity)}(?![\\p{L}\\p{N}])`,
    "u",
  );
  return pattern.test(rawText);
}

interface KnownEmployerRef {
  normalized: string;
  raw: string;
  ownerKey: string;
}

function hasForeignEmployerMention(
  proofText: string,
  candidateSpanText: string,
  candidateOwnerKey: string,
  knownEmployers: readonly KnownEmployerRef[],
  analysis: ProofAnalysis,
): boolean {
  if (!proofText.trim() || knownEmployers.length === 0) return false;
  const normalizedProof = analysis.entity(proofText);
  if (!normalizedProof) return false;
  const normalizedCandidate = analysis.entity(candidateSpanText);

  for (const employer of knownEmployers) {
    if (employer.ownerKey === candidateOwnerKey) continue;
    if (employer.normalized.length >= 3) {
      if (PROOF_STOP_WORDS.has(employer.normalized)) continue;
      if (
        textMentionsNormalizedEntity(normalizedProof, employer.normalized) &&
        !textMentionsNormalizedEntity(normalizedCandidate, employer.normalized)
      ) {
        return true;
      }
      continue;
    }
    if (
      employer.normalized.length === 2 &&
      employer.raw.length === 2 &&
      employer.raw === employer.raw.toUpperCase() &&
      /^[\p{Lu}\p{N}]{2}$/u.test(employer.raw)
    ) {
      if (
        textMentionsExactCaseEntity(proofText, employer.raw) &&
        !textMentionsExactCaseEntity(candidateSpanText, employer.raw)
      ) {
        return true;
      }
    }
  }
  return false;
}

function buildProvenanceLabel(input: {
  attribution: ProofBankAttributionKind;
  employerName: string | null;
  roleTitle: string | null;
  projects: readonly ResolvedProofBankProjectRef[];
}): string {
  const projectSuffix =
    input.projects.length > 0
      ? `${input.projects.length === 1 ? "Project" : "Projects"}: ${input.projects
          .map((project) => project.name)
          .join(", ")}`
      : null;

  if (input.attribution === "unattributed") {
    return "Unattributed (no employer or project linked)";
  }

  if (input.attribution === "project") {
    if (!projectSuffix) {
      return "Unattributed (no employer or project linked)";
    }
    return input.roleTitle
      ? `${projectSuffix} — ${input.roleTitle}`
      : projectSuffix;
  }

  const base =
    input.employerName && input.roleTitle
      ? `${input.employerName} — ${input.roleTitle}`
      : input.employerName
        ? input.employerName
        : input.roleTitle
          ? `${input.roleTitle} (no employer named)`
          : "Unattributed (no employer or project linked)";

  return projectSuffix ? `${base} (${projectSuffix})` : base;
}

function formatExperienceProvenance(
  experience: CandidateExperience,
  entry: CandidateProofBankEntry,
  projects: ResolvedProofBankProjectRef[],
  explicit: boolean,
): ResolvedProofBankProvenance {
  const employerName =
    trimNullable(experience.companyName) ?? trimNullable(entry.employerName);
  const roleTitle =
    trimNullable(experience.title) ?? trimNullable(entry.roleTitle);
  return {
    attribution: "experience",
    source: explicit ? "saved" : "inferred",
    explicit,
    experienceId: experience.id,
    employerName,
    roleTitle,
    startDate: trimNullable(experience.startDate),
    endDate: experience.isCurrent
      ? "present"
      : trimNullable(experience.endDate),
    isCurrent: experience.isCurrent,
    projects,
    label: buildProvenanceLabel({
      attribution: "experience",
      employerName,
      roleTitle,
      projects,
    }),
    ...(explicit ? {} : { note: INFERRED_PROOF_PROVENANCE_NOTE }),
  };
}

function formatEmployerProvenance(input: {
  employerName: string | null;
  roleTitle: string | null;
  projects: ResolvedProofBankProjectRef[];
  explicit: boolean;
  note?: string;
}): ResolvedProofBankProvenance {
  const note =
    input.note ?? (input.explicit ? undefined : INFERRED_PROOF_PROVENANCE_NOTE);
  return {
    attribution: "employer",
    source: input.explicit ? "saved" : "inferred",
    explicit: input.explicit,
    experienceId: null,
    employerName: input.employerName,
    roleTitle: input.roleTitle,
    startDate: null,
    endDate: null,
    isCurrent: false,
    projects: input.projects,
    label: buildProvenanceLabel({
      attribution: "employer",
      employerName: input.employerName,
      roleTitle: input.roleTitle,
      projects: input.projects,
    }),
    ...(note ? { note } : {}),
  };
}

function formatProjectProvenance(
  projects: ResolvedProofBankProjectRef[],
  explicit: boolean,
  roleTitle: string | null = null,
  note?: string,
): ResolvedProofBankProvenance {
  const resolvedNote =
    note ?? (explicit ? undefined : INFERRED_PROOF_PROVENANCE_NOTE);
  return {
    attribution: "project",
    source: explicit ? "saved" : "inferred",
    explicit,
    experienceId: null,
    employerName: null,
    roleTitle,
    startDate: null,
    endDate: null,
    isCurrent: false,
    projects,
    label: buildProvenanceLabel({
      attribution: "project",
      employerName: null,
      roleTitle,
      projects,
    }),
    ...(resolvedNote ? { note: resolvedNote } : {}),
  };
}

function formatUnattributedProvenance(
  note = UNATTRIBUTED_PROOF_PROVENANCE_NOTE,
): ResolvedProofBankProvenance {
  return {
    attribution: "unattributed",
    source: "none",
    explicit: false,
    experienceId: null,
    employerName: null,
    roleTitle: null,
    startDate: null,
    endDate: null,
    isCurrent: false,
    projects: [],
    label: buildProvenanceLabel({
      attribution: "unattributed",
      employerName: null,
      roleTitle: null,
      projects: [],
    }),
    note,
  };
}

/**
 * Exact employer owner key for ambiguity detection. Distinct legal entities
 * (e.g. "Orchid LLC" vs "Orchid Ltd") stay distinct owners so cross-entity
 * ambiguity is never silently collapsed.
 */
function exactEmployerOwnerKey(exact: string, fallbackId: string): string {
  return exact ? `employer:${exact}` : `exp:${fallbackId}`;
}

interface CandidateMatchScore {
  kind: "experience" | "project";
  id: string;
  ownerKey: string;
  experience?: CandidateExperience;
  project?: CandidateProject;
  exactSubstring: boolean;
  exactClaimMatch: boolean;
  overlappingClaim: boolean;
  bestUnitContainment: number;
  bestUnitShared: number;
  allRequiredMetricsMatch: boolean;
  strong: boolean;
  score: number;
}

interface UnitEvidence {
  text: string;
  normalized: string;
  tokens: Set<string>;
  nonMetricTokens: Set<string>;
  groundableMetrics: Set<string>;
}

const MAX_ACHIEVEMENT_STORY_WINDOW = 4;

function buildUnitEvidence(text: string, terms: EvidenceTerms): UnitEvidence {
  const tokens = terms.tokens(text);
  return {
    text,
    normalized: normalizeMatchText(text),
    tokens,
    nonMetricTokens: nonMetricContentTokens(tokens),
    groundableMetrics: terms.groundableMetrics(text),
  };
}

function reuseByText<T>(compute: (text: string) => T) {
  const results = new Map<string, T>();
  return (text: string): T => {
    const existing = results.get(text);
    if (existing !== undefined) return existing;
    const result = compute(text);
    results.set(text, result);
    return result;
  };
}

// One resolution only. Reuse text analysis, never a match or its owner.
function createProofAnalysis(projects: readonly CandidateProject[]) {
  const terms: EvidenceTerms = {
    tokens: reuseByText(contentTokens),
    requiredMetrics: reuseByText((text) =>
      extractMatchMetrics(text, "required"),
    ),
    groundableMetrics: reuseByText((text) =>
      extractMatchMetrics(text, "groundable"),
    ),
  };
  const unit = reuseByText((text) => buildUnitEvidence(text, terms));
  return {
    projectById: new Map(projects.map((project) => [project.id, project])),
    // Span membership is by occurrence, even for identical achievements.
    unit: (text: string) => ({ ...unit(text) }),
    ...terms,
    subjects: reuseByText(nonPolaritySubjectTokens),
    negations: reuseByText(extractNegationTargets),
    clauses: reuseByText((text) => parseClauses(text, terms)),
    transitions: reuseByText(extractMetricTransitions),
    bounds: reuseByText(extractProseBounds),
    entity: reuseByText(normalizeProofEntityName),
  };
}

type ProofAnalysis = ReturnType<typeof createProofAnalysis>;

function scoreCandidatesAgainstProof(
  entry: CandidateProofBankEntry,
  experiences: readonly CandidateExperience[],
  projects: readonly CandidateProject[],
  analysis: ProofAnalysis,
): CandidateMatchScore[] {
  const primaryProofCombined = [entry.title, entry.claim, entry.heroMetric]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" ");
  const primaryProofMetrics = [
    ...analysis.requiredMetrics(primaryProofCombined),
  ];
  const primaryProofTokens = analysis.tokens(primaryProofCombined);
  const primaryProofNonMetricTokens =
    nonMetricContentTokens(primaryProofTokens);
  const normalizedClaim = normalizeMatchText(entry.claim);
  const claimTokens = analysis.tokens(entry.claim);
  const supportingContextText = entry.supportingContext?.trim() ?? "";
  const supportingContextMetrics = [
    ...analysis.requiredMetrics(supportingContextText),
  ];
  const supportingContextSubjectTokens = analysis.subjects(
    supportingContextText,
  );
  const titleText = entry.title?.trim() ?? "";
  const titleMetrics = [...analysis.requiredMetrics(titleText)];
  const titleSubjectTokens = analysis.subjects(titleText);
  const heroMetricText = entry.heroMetric?.trim() ?? "";
  const heroMetricMetrics = [...analysis.requiredMetrics(heroMetricText)];
  const heroMetricSubjectTokens = analysis.subjects(heroMetricText);
  const allProofText = [
    titleText,
    entry.claim,
    heroMetricText,
    supportingContextText,
  ]
    .filter(Boolean)
    .join(" ");

  const knownEmployers: KnownEmployerRef[] = [];
  const seenEmployerKeys = new Set<string>();
  for (const exp of experiences) {
    if (exp.isDraft) continue;
    const raw = exp.companyName?.trim() ?? "";
    const normalized = analysis.entity(raw);
    const ownerKey = exactEmployerOwnerKey(
      analysis.entity(exp.companyName ?? ""),
      exp.id,
    );
    if (!normalized || seenEmployerKeys.has(`${ownerKey}:${normalized}`)) {
      continue;
    }
    seenEmployerKeys.add(`${ownerKey}:${normalized}`);
    knownEmployers.push({ normalized, raw, ownerKey });
  }

  const scoreCandidateEvidence = (input: {
    ownerKey: string;
    candidateHeaderText: string;
    singleUnits: readonly UnitEvidence[];
    achievementUnits: readonly UnitEvidence[];
  }): Omit<
    CandidateMatchScore,
    "kind" | "id" | "ownerKey" | "experience" | "project"
  > => {
    const { ownerKey, candidateHeaderText, singleUnits, achievementUnits } =
      input;
    const allUnits = singleUnits;
    const allUnitTexts = allUnits.map((unit) => unit.text);
    const headerSubjectTokens = analysis.subjects(candidateHeaderText);

    let exactMatch = false;
    let exactClaimMatch = false;
    let strongMatch = false;
    let overlappingClaim = false;
    let bestUnitContainment = 0;
    let bestUnitShared = 0;
    let bestScore = 0;
    let anySpanMetricsAgree = false;

    const metricFieldSubjectGrounded = (
      fieldMetrics: readonly string[],
      fieldSubjectTokens: ReadonlySet<string>,
      spanUnits: readonly UnitEvidence[],
      includeHeader: boolean,
    ): boolean => {
      if (fieldMetrics.length === 0 || fieldSubjectTokens.size < 2) return true;
      const spanSubjectTokens = new Set<string>();
      for (const unit of spanUnits) {
        for (const token of unit.nonMetricTokens) {
          spanSubjectTokens.add(token);
        }
      }
      if (includeHeader) {
        for (const token of headerSubjectTokens) {
          spanSubjectTokens.add(token);
        }
      }
      const shared = countSharedTokens(fieldSubjectTokens, spanSubjectTokens);
      return shared >= 1 && shared / fieldSubjectTokens.size >= 0.5;
    };

    const supportingContextValidForSpan = (
      spanUnits: readonly UnitEvidence[],
    ): boolean => {
      if (!supportingContextText) return true;
      if (
        hasScopedNegationConflict(
          supportingContextText,
          spanUnits,
          allUnits,
          analysis,
        )
      ) {
        return false;
      }
      if (
        hasPolarityOrClauseMetricConflict(
          supportingContextText,
          allUnitTexts,
          analysis,
        )
      ) {
        return false;
      }
      const spanSet = new Set(spanUnits);
      const spanNonMetricTokens = new Set<string>();
      for (const unit of spanUnits) {
        for (const token of unit.nonMetricTokens) {
          spanNonMetricTokens.add(token);
        }
      }
      for (const metric of supportingContextMetrics) {
        const grounded = allUnits.some((unit) => {
          if (!unit.groundableMetrics.has(metric)) return false;
          if (supportingContextSubjectTokens.size === 0) return true;
          if (spanSet.has(unit)) {
            const sharedWithSpan = countSharedTokens(
              supportingContextSubjectTokens,
              spanNonMetricTokens,
            );
            return supportingContextSubjectTokens.size >= 2
              ? sharedWithSpan >= 1 &&
                  sharedWithSpan / supportingContextSubjectTokens.size >= 0.5
              : sharedWithSpan >= 1;
          }
          const sharedNonMetric = countSharedTokens(
            supportingContextSubjectTokens,
            unit.nonMetricTokens,
          );
          if (sharedNonMetric < 2) return false;
          const unitRecall =
            sharedNonMetric / Math.max(1, unit.nonMetricTokens.size);
          const contextRecall =
            sharedNonMetric / supportingContextSubjectTokens.size;
          return unitRecall >= 0.6 || contextRecall >= 0.7;
        });
        if (!grounded) return false;
      }
      return true;
    };

    const auxiliaryFieldsValidForSpan = (
      spanUnits: readonly UnitEvidence[],
    ) => {
      const spanTexts = spanUnits.map((unit) => unit.text);
      const spanCombinedText = spanTexts.join(" ");
      const spanAndHeaderText = [candidateHeaderText, spanCombinedText]
        .filter(Boolean)
        .join(" ");
      if (
        hasForeignEmployerMention(
          allProofText,
          spanAndHeaderText,
          ownerKey,
          knownEmployers,
          analysis,
        )
      ) {
        return false;
      }
      if (!supportingContextValidForSpan(spanUnits)) {
        return false;
      }
      if (hasNegationConflict(entry.claim, spanCombinedText, analysis))
        return false;
      if (hasPolarityOrClauseMetricConflict(entry.claim, spanTexts, analysis)) {
        return false;
      }
      if (titleText) {
        if (
          hasScopedNegationConflict(titleText, spanUnits, allUnits, analysis)
        ) {
          return false;
        }
        if (
          hasPolarityOrClauseMetricConflict(titleText, allUnitTexts, analysis)
        ) {
          return false;
        }
        if (
          !metricFieldSubjectGrounded(
            titleMetrics,
            titleSubjectTokens,
            spanUnits,
            true,
          )
        ) {
          return false;
        }
      }
      if (heroMetricText) {
        if (hasNegationConflict(heroMetricText, spanCombinedText, analysis))
          return false;
        if (
          hasPolarityOrClauseMetricConflict(heroMetricText, spanTexts, analysis)
        ) {
          return false;
        }
        if (
          !metricFieldSubjectGrounded(
            heroMetricMetrics,
            heroMetricSubjectTokens,
            spanUnits,
            false,
          )
        ) {
          return false;
        }
      }
      return true;
    };

    const metricUnitRecallPasses = (unit: UnitEvidence): boolean => {
      if (unit.nonMetricTokens.size < 2) return false;
      const sharedNonMetric = countSharedTokens(
        unit.nonMetricTokens,
        primaryProofNonMetricTokens,
      );
      const nonMetricRecall = sharedNonMetric / unit.nonMetricTokens.size;
      if (nonMetricRecall < 0.75) return false;
      const sharedAll = countSharedTokens(unit.tokens, primaryProofTokens);
      return sharedAll / Math.max(1, unit.tokens.size) >= 0.75;
    };

    const evaluateSpan = (
      spanUnits: readonly UnitEvidence[],
      isMultiUnit: boolean,
    ) => {
      const spanTexts = spanUnits.map((unit) => unit.text);
      const spanCombinedText = spanTexts.join(" ");

      // 1. Every required primary metric must exist in the span.
      // For multi-unit achievement windows, each metric must come from a unit
      // whose own non-metric subject/clauses are strongly preserved in the proof
      // so an unrelated achievement can never donate its number.
      const spanMetricsAgree = primaryProofMetrics.every((metric) =>
        spanUnits.some(
          (unit) =>
            unit.groundableMetrics.has(metric) &&
            (!isMultiUnit || metricUnitRecallPasses(unit)),
        ),
      );
      if (!spanMetricsAgree) return;

      anySpanMetricsAgree = true;

      if (!isMultiUnit) {
        const single = spanUnits[0]!;
        if (
          normalizedClaim.length > 0 &&
          normalizedClaim === single.normalized
        ) {
          exactClaimMatch = true;
          if (auxiliaryFieldsValidForSpan(spanUnits)) {
            exactMatch = true;
            strongMatch = true;
            bestScore = Math.max(bestScore, 2);
          }
        }
      }

      if (claimTokens.size < 2) return;

      const spanTokens = new Set<string>();
      for (const unit of spanUnits) {
        for (const token of unit.tokens) {
          spanTokens.add(token);
        }
      }

      const shared = countSharedTokens(claimTokens, spanTokens);
      const containment = shared / claimTokens.size;
      if (
        containment > bestUnitContainment ||
        (containment === bestUnitContainment && shared > bestUnitShared)
      ) {
        bestUnitContainment = containment;
        bestUnitShared = shared;
      }

      const hasClaimContradiction =
        hasNegationConflict(entry.claim, spanCombinedText, analysis) ||
        hasPolarityOrClauseMetricConflict(entry.claim, spanTexts, analysis);
      if (hasClaimContradiction) return;

      // Competing overlap detection (fail closed whenever another employer,
      // project, or sibling stint plausibly owns the same claim).
      if (
        (!isMultiUnit &&
          ((claimTokens.size >= 3 && containment >= 0.55 && shared >= 3) ||
            (claimTokens.size === 2 && containment === 1 && shared >= 2))) ||
        (isMultiUnit &&
          claimTokens.size >= 4 &&
          containment >= 0.55 &&
          shared >= 4)
      ) {
        overlappingClaim = true;
      }

      // Deterministic certainty criteria for paraphrased, reordered, or
      // multi-sentence split achievements.
      const minTokens = primaryProofMetrics.length > 0 ? 3 : 4;
      const meetsParaphraseCertainty = !isMultiUnit
        ? claimTokens.size >= minTokens &&
          shared >= minTokens &&
          containment >= 0.7
        : claimTokens.size >= 6 &&
          shared >= 6 &&
          containment >= 0.75 &&
          countSharedTokens(claimTokens, spanUnits[0]!.tokens) >= 2 &&
          countSharedTokens(
            claimTokens,
            spanUnits[spanUnits.length - 1]!.tokens,
          ) >= 2;

      if (meetsParaphraseCertainty && auxiliaryFieldsValidForSpan(spanUnits)) {
        strongMatch = true;
        bestScore = Math.max(bestScore, 1 + containment);
      }
    };

    for (const unit of allUnits) {
      if (!unit.normalized) continue;
      evaluateSpan([unit], false);
    }

    // Evaluate contiguous achievement windows (length 2..4) for experiences
    // whose multi-sentence accomplishments were split into adjacent items.
    for (let start = 0; start < achievementUnits.length; start += 1) {
      const maxEnd = Math.min(
        achievementUnits.length,
        start + MAX_ACHIEVEMENT_STORY_WINDOW,
      );
      for (let end = start + 2; end <= maxEnd; end += 1) {
        evaluateSpan(achievementUnits.slice(start, end), true);
      }
    }

    return {
      exactSubstring: exactMatch,
      exactClaimMatch,
      overlappingClaim,
      bestUnitContainment,
      bestUnitShared,
      allRequiredMetricsMatch: anySpanMetricsAgree,
      strong: strongMatch,
      score: strongMatch ? bestScore : 0,
    };
  };

  const candidates: CandidateMatchScore[] = [];

  for (const experience of experiences) {
    if (experience.isDraft) continue;
    const summaryText = trimNullable(experience.summary);
    const achievementTexts = experience.achievements
      .map((part) => part.trim())
      .filter(Boolean);
    const achievementUnits = achievementTexts.map(analysis.unit);
    const singleUnits = [
      ...(summaryText ? [analysis.unit(summaryText)] : []),
      ...achievementUnits,
    ];
    if (singleUnits.length === 0) continue;

    const ownerKey = exactEmployerOwnerKey(
      analysis.entity(experience.companyName ?? ""),
      experience.id,
    );
    const candidateHeaderText = [experience.companyName, experience.title]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(" ");

    candidates.push({
      kind: "experience",
      id: experience.id,
      ownerKey,
      experience,
      ...scoreCandidateEvidence({
        ownerKey,
        candidateHeaderText,
        singleUnits,
        achievementUnits,
      }),
    });
  }

  for (const project of projects) {
    const unitTexts = [project.summary, project.outcome].filter(
      (part): part is string => Boolean(part?.trim()),
    );
    if (unitTexts.length === 0) continue;
    const singleUnits = unitTexts.map(analysis.unit);
    const ownerKey = `project:${project.id}`;
    const candidateHeaderText = [project.name, project.role]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(" ");

    candidates.push({
      kind: "project",
      id: project.id,
      ownerKey,
      project,
      ...scoreCandidateEvidence({
        ownerKey,
        candidateHeaderText,
        singleUnits,
        achievementUnits: [],
      }),
    });
  }

  return candidates.sort((left, right) => right.score - left.score);
}

/**
 * Matches confirmed non-draft experiences strictly by exact normalized entity
 * name (equating only orthographic variants like accents and dotted legal
 * abbreviations such as `L.L.C.` === `LLC`). Never strips brand or legal words
 * like `Labs` or `LLC` so an `Orchid` proof can never be reassigned to
 * `Orchid Labs` or `Orchid LLC` on name/title similarity alone.
 */
function findMatchingExperiencesByEmployerName(
  employerName: string,
  experiences: readonly CandidateExperience[],
  analysis: ProofAnalysis,
): CandidateExperience[] {
  const nonDraft = experiences.filter((exp) => !exp.isDraft);
  const exactNeedle = analysis.entity(employerName);
  if (!exactNeedle) return [];
  return nonDraft.filter(
    (exp) => analysis.entity(exp.companyName ?? "") === exactNeedle,
  );
}

function narrowExplicitEmployerToExperience(
  entry: CandidateProofBankEntry,
  matchingExperiences: readonly CandidateExperience[],
  explicitEmployerName: string,
  explicitRoleTitle: string | null,
  projects: ResolvedProofBankProjectRef[],
  analysis: ProofAnalysis,
): ResolvedProofBankProvenance {
  if (explicitRoleTitle) {
    const normalizedRole = analysis.entity(explicitRoleTitle);
    const roleMatches = matchingExperiences.filter(
      (exp) => analysis.entity(exp.title ?? "") === normalizedRole,
    );
    // Never overwrite a conflicting saved roleTitle with a different role's title.
    if (roleMatches.length === 0) {
      return formatEmployerProvenance({
        employerName: explicitEmployerName,
        roleTitle: explicitRoleTitle,
        projects,
        explicit: true,
      });
    }
    if (roleMatches.length === 1) {
      return formatExperienceProvenance(roleMatches[0]!, entry, projects, true);
    }
    const scored = scoreCandidatesAgainstProof(
      entry,
      roleMatches,
      [],
      analysis,
    );
    const strongMatches = scored.filter(
      (candidate) => candidate.strong && candidate.experience,
    );
    const top1 = strongMatches[0];
    const blockedBySiblingStint =
      top1 !== undefined &&
      scored.some(
        (candidate) =>
          candidate.id !== top1.id &&
          (candidate.strong ||
            candidate.exactClaimMatch ||
            candidate.overlappingClaim),
      );
    if (
      strongMatches.length === 1 &&
      top1?.experience &&
      !blockedBySiblingStint
    ) {
      // Narrowing between multiple stints via achievement match is inferred,
      // not a saved link; mark source: "inferred" so models and imports know.
      return formatExperienceProvenance(
        top1.experience,
        entry,
        projects,
        false,
      );
    }
    return formatEmployerProvenance({
      employerName: explicitEmployerName,
      roleTitle: explicitRoleTitle,
      projects,
      explicit: true,
    });
  }

  // Without an explicit roleTitle, narrowing an employer-scoped proof to a
  // specific role via grounded achievement evidence is inferred
  // (source: "inferred"), never promoted to a saved experience link.
  const scored = scoreCandidatesAgainstProof(
    entry,
    matchingExperiences,
    [],
    analysis,
  );
  const strongMatches = scored.filter(
    (candidate) => candidate.strong && candidate.experience,
  );
  const top1 = strongMatches[0];
  const blockedBySiblingStint =
    top1 !== undefined &&
    scored.some(
      (candidate) =>
        candidate.id !== top1.id &&
        (candidate.strong ||
          candidate.exactClaimMatch ||
          candidate.overlappingClaim),
    );
  if (
    strongMatches.length === 1 &&
    top1?.experience &&
    !blockedBySiblingStint
  ) {
    return formatExperienceProvenance(top1.experience, entry, projects, false);
  }

  return formatEmployerProvenance({
    employerName: explicitEmployerName,
    roleTitle: null,
    projects,
    explicit: true,
  });
}

/**
 * Resolves explicit employer/role/project provenance for a single proof-bank
 * entry. Explicit saved links always take precedence and preserve their scope;
 * missing or draft experience links never silently re-attribute to another
 * employer. Legacy unlinked entries are conservatively reconciled against saved
 * experiences/projects with strict metric agreement and marked `source: "inferred"`
 * when uniquely grounded or `attribution: "unattributed"` whenever ambiguous.
 */
export function resolveProofEntryProvenance(
  entry: CandidateProofBankEntry,
  profile: Pick<CandidateProfile, "experiences" | "projects">,
): ResolvedProofBankProvenance {
  return resolveEntry(entry, profile, createProofAnalysis(profile.projects));
}

function resolveEntry(
  entry: CandidateProofBankEntry,
  profile: Pick<CandidateProfile, "experiences" | "projects">,
  analysis: ProofAnalysis,
): ResolvedProofBankProvenance {
  const rawProjectIds = entry.projectIds.map((id) => id.trim()).filter(Boolean);
  const explicitProjects: ResolvedProofBankProjectRef[] = rawProjectIds
    .map((id) => analysis.projectById.get(id))
    .filter((project): project is CandidateProject => Boolean(project))
    .map((project) => ({
      id: project.id,
      name: project.name,
      role: trimNullable(project.role),
    }));

  const explicitExperienceId = trimNullable(entry.experienceId);
  const explicitEmployerName = trimNullable(entry.employerName);
  const explicitRoleTitle = trimNullable(entry.roleTitle);

  if (explicitExperienceId) {
    const confirmedExperience = profile.experiences.find(
      (exp) => !exp.isDraft && exp.id === explicitExperienceId,
    );
    if (confirmedExperience) {
      return formatExperienceProvenance(
        confirmedExperience,
        entry,
        explicitProjects,
        true,
      );
    }
    // Explicit experienceId points to a draft or deleted experience: preserve
    // any explicit employer/project scope, or report unattributed — never fall
    // through to heuristic text matching against a different employer.
    if (explicitEmployerName) {
      return formatEmployerProvenance({
        employerName: explicitEmployerName,
        roleTitle: explicitRoleTitle,
        projects: explicitProjects,
        explicit: true,
        note: MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
      });
    }
    if (explicitProjects.length > 0) {
      return formatProjectProvenance(
        explicitProjects,
        true,
        explicitRoleTitle,
        MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
      );
    }
    return formatUnattributedProvenance(
      MISSING_OR_DRAFT_EXPERIENCE_PROVENANCE_NOTE,
    );
  }

  if (explicitEmployerName) {
    const matchingExperiences = findMatchingExperiencesByEmployerName(
      explicitEmployerName,
      profile.experiences,
      analysis,
    );
    if (matchingExperiences.length > 0) {
      return narrowExplicitEmployerToExperience(
        entry,
        matchingExperiences,
        explicitEmployerName,
        explicitRoleTitle,
        explicitProjects,
        analysis,
      );
    }
    return formatEmployerProvenance({
      employerName: explicitEmployerName,
      roleTitle: explicitRoleTitle,
      projects: explicitProjects,
      explicit: true,
    });
  }

  // Keep project-linked proofs with a role title at project scope rather than
  // reclassifying them as employer evidence. If every linked project was
  // deleted (dangling projectIds), never fall through to employer inference.
  if (explicitProjects.length > 0) {
    return formatProjectProvenance(explicitProjects, true, explicitRoleTitle);
  }
  if (rawProjectIds.length > 0) {
    return formatUnattributedProvenance(MISSING_PROJECT_PROVENANCE_NOTE);
  }

  // A role title alone without an employer never creates an experience link.
  if (explicitRoleTitle) {
    return formatEmployerProvenance({
      employerName: null,
      roleTitle: explicitRoleTitle,
      projects: [],
      explicit: true,
    });
  }

  // Legacy unlinked entry: deterministically ground against saved experiences
  // and projects requiring strong claim coverage (single unit or coherent
  // contiguous achievement story), strict signed/operator metric agreement,
  // zero negation/polarity/clause conflicts, and zero competing owner ambiguity.
  const scored = scoreCandidatesAgainstProof(
    entry,
    profile.experiences,
    profile.projects,
    analysis,
  );
  const strongMatches = scored.filter((candidate) => candidate.strong);
  const top1 = strongMatches[0];
  if (!top1) {
    return formatUnattributedProvenance();
  }

  const blockedByOtherOwner = scored.some(
    (candidate) =>
      candidate.ownerKey !== top1.ownerKey &&
      (candidate.strong ||
        candidate.exactClaimMatch ||
        candidate.overlappingClaim),
  );

  if (blockedByOtherOwner) {
    return formatUnattributedProvenance();
  }

  if (top1.kind === "project" && top1.project) {
    return formatProjectProvenance(
      [
        {
          id: top1.project.id,
          name: top1.project.name,
          role: trimNullable(top1.project.role),
        },
      ],
      false,
    );
  }

  if (top1.kind === "experience" && top1.experience) {
    const sameOwnerAmbiguous = scored.some(
      (candidate) =>
        candidate.id !== top1.id &&
        candidate.ownerKey === top1.ownerKey &&
        (candidate.strong ||
          candidate.exactClaimMatch ||
          candidate.overlappingClaim),
    );
    if (sameOwnerAmbiguous) {
      return formatEmployerProvenance({
        employerName: trimNullable(top1.experience.companyName),
        roleTitle: null,
        projects: [],
        explicit: false,
      });
    }
    return formatExperienceProvenance(top1.experience, entry, [], false);
  }

  return formatUnattributedProvenance();
}

export function resolveProofBankProvenance(
  profile: ProofBankProvenanceProfile,
): ProofBankEntryWithProvenance[] {
  if (profile.proofBank.length === 0) return [];
  const analysis = createProofAnalysis(profile.projects);
  return profile.proofBank.map((entry) => ({
    entry,
    provenance: resolveEntry(entry, profile, analysis),
  }));
}

export function toModelProofBankProvenance(
  provenance: ResolvedProofBankProvenance,
): ModelProofBankProvenance {
  return {
    attribution: provenance.attribution,
    source: provenance.source,
    label: provenance.label,
    experienceId: provenance.experienceId,
    employerName: provenance.employerName,
    roleTitle: provenance.roleTitle,
    ...(provenance.projects.length > 0
      ? { projects: provenance.projects }
      : {}),
    ...(provenance.note ? { note: provenance.note } : {}),
  };
}

/**
 * Formats proof-bank entries for model consumption with explicit employer,
 * role, or project provenance (distinguishing saved vs inferred vs unattributed)
 * leading every record so models never receive a flat, unattributed metric list.
 */
export function formatProofBankForModel(
  profile: ProofBankProvenanceProfile,
): ModelProofBankEntry[] {
  return resolveProofBankProvenance(profile).map(({ entry, provenance }) => ({
    provenance: toModelProofBankProvenance(provenance),
    id: entry.id,
    title: entry.title,
    claim: entry.claim,
    heroMetric: entry.heroMetric,
    supportingContext: entry.supportingContext,
    roleFamilies: entry.roleFamilies,
    projectIds: entry.projectIds,
    linkIds: entry.linkIds,
  }));
}
