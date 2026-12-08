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
  "the and for with from that this into over across through using used about more than within per to of in on by at as an a or up was were are is be been has have had its their our all new via also while after before".split(
    " ",
  ),
);

const RESIDUE_CONFLICT_PATTERN =
  /\b(?:no|not|never|neither|nor|without|cannot|can['’]t|can\s+t|didn['’]t|didn\s+t|doesn['’]t|doesn\s+t|don['’]t|don\s+t|won['’]t|won\s+t|wouldn['’]t|wouldn\s+t|couldn['’]t|couldn\s+t|shouldn['’]t|shouldn\s+t|hasn['’]t|hasn\s+t|haven['’]t|haven\s+t|hadn['’]t|hadn\s+t|isn['’]t|isn\s+t|aren['’]t|aren\s+t|wasn['’]t|wasn\s+t|weren['’]t|weren\s+t|failed|failing|unable|avoided|prevented|instead|rather|except|unlike|opposite|reversed)\b/gu;

function extractConflictWords(normalizedText: string): Set<string> {
  return new Set(
    [...normalizedText.matchAll(RESIDUE_CONFLICT_PATTERN)].map((m) =>
      m[0].replace(/\s+/gu, " "),
    ),
  );
}

function findWordBoundedSubstringMatch(
  haystack: string,
  needle: string,
): { start: number; end: number } | null {
  if (!needle || needle.length > haystack.length) return null;
  const isCjk = HAS_CJK_PATTERN.test(needle);
  let fromIndex = 0;
  while (fromIndex <= haystack.length - needle.length) {
    const start = haystack.indexOf(needle, fromIndex);
    if (start === -1) return null;
    const end = start + needle.length;
    const leftOk = isCjk || start === 0 || haystack[start - 1] === " ";
    const rightOk = isCjk || end === haystack.length || haystack[end] === " ";
    if (leftOk && rightOk) {
      return { start, end };
    }
    fromIndex = start + 1;
  }
  return null;
}

function hasResidueConflict(
  haystack: string,
  match: { start: number; end: number },
): boolean {
  const before = haystack.slice(0, match.start);
  const after = haystack.slice(match.end);
  return (
    extractConflictWords(before).size > 0 ||
    extractConflictWords(after).size > 0
  );
}

const HAS_CJK_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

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
 * leaving Japanese dakuten/handakuten (U+3099/U+309A) intact.
 */
function foldLatinDiacritics(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .normalize("NFKC");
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
 * preserves metric/tech symbols (%, +, #, .) as well as leading numeric minus
 * signs (`-30%` / `−30%`).
 */
function normalizeMatchText(value: string | null | undefined): string {
  if (!value) return "";
  return foldLatinDiacritics(value)
    .replace(/\u2212/gu, "-")
    .replace(/(?<=\d),(?=\d{3}(?!\d))/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%+#.-]+/gu, " ")
    .replace(
      /(?<=[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}])-|-+(?![$€£¥₹₩]?\d)/gu,
      " ",
    )
    .replace(/(?:^|\s)[.#+]+(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function contentTokens(value: string | null | undefined): Set<string> {
  const normalized = normalizeMatchText(value);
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
          tokens.add(latin);
        }
      }
      for (const metric of extractMetricTokens(token)) {
        tokens.add(metric);
      }
      continue;
    }
    if (token.length >= 3 || /\d/u.test(token)) {
      tokens.add(token);
    }
  }
  return tokens;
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

const METRIC_TOKEN_PATTERN = new RegExp(
  String.raw`(?:(?<![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}])([+\-\u2212])?(?:(?<![\p{Script=Latin}\p{N}])(usd|eur|gbp|chf|cad|aud|jpy|inr|sgd|sek|nok|dkk|pln|brl|mxn|hkd|nzd|krw|cny|rmb)\s*|([$€£¥₹₩])\s*))?(?:(?<![+\-\u2212\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}])([+\-\u2212]))?(?<![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}.])(\d+(?:\.\d+)?)(?:(?:\s*((?:${KNOWN_RATE_NUMERATOR_SOURCE})\s*\/\s*[a-z]+|[a-zµμ]+\s*\/\s*(?:${RATE_DENOMINATOR_SOURCE})|\/\s*(?:${RATE_DENOMINATOR_SOURCE})|${KNOWN_SPACE_UNIT_SOURCE})|([a-zµμ]+(?:\s*\/\s*[a-z]+)?))(?!\s*\/\s*[a-zµμ]|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]))?(?:\s*([$€£¥₹₩])|\s+(usd|eur|gbp|chf|cad|aud|jpy|inr|sgd|sek|nok|dkk|pln|brl|mxn|hkd|nzd|krw|cny|rmb|dollars?|euros?|pounds?)(?!\s*\/\s*[a-zµμ]|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]))?`,
  "giu",
);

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
 * Extracts quantitative metric tokens while preserving every numeric figure
 * and explicit sign (`+30%`, `-30%`, `−30%`, `-$2M`, `+$2M`, `2,024`, `2000`),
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
    const rawSign = match[1] ?? match[4] ?? "";
    const rawPrefixCurrency = match[2] ?? match[3] ?? "";
    const num = match[5] ?? "";
    let rawUnit = match[6] ?? match[7] ?? "";
    let rawSuffixCurrency = match[8] ?? match[9] ?? "";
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
    const sign = rawSign === "\u2212" ? "-" : rawSign;
    const rawCurrency = rawPrefixCurrency || rawSuffixCurrency;
    const currency = rawCurrency
      ? (CURRENCY_PREFIX_ALIASES[rawCurrency] ?? rawCurrency)
      : "";
    const unit = normalizeMetricUnit(rawUnit);
    metrics.add(`${sign}${currency}${num}${unit}`);
  }
  return metrics;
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
function exactEmployerOwnerKey(
  companyName: string | null | undefined,
  fallbackId: string,
): string {
  const exact = normalizeProofEntityName(companyName);
  return exact ? `employer:${exact}` : `exp:${fallbackId}`;
}

interface CandidateMatchScore {
  kind: "experience" | "project";
  id: string;
  ownerKey: string;
  experience?: CandidateExperience;
  project?: CandidateProject;
  exactSubstring: boolean;
  bestUnitContainment: number;
  bestUnitShared: number;
  allRequiredMetricsMatch: boolean;
  strong: boolean;
  score: number;
}

function scoreCandidatesAgainstProof(
  entry: CandidateProofBankEntry,
  experiences: readonly CandidateExperience[],
  projects: readonly CandidateProject[],
): CandidateMatchScore[] {
  const proofCombined = [
    entry.title,
    entry.claim,
    entry.heroMetric,
    entry.supportingContext,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" ");
  const allProofMetrics = [...extractMetricTokens(proofCombined)];
  const proofAuxiliaryConflicts = extractConflictWords(
    normalizeMatchText(
      [entry.title, entry.heroMetric]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(" "),
    ),
  );
  const proofUnits = [entry.claim, entry.supportingContext]
    .filter((unit): unit is string => Boolean(unit?.trim()))
    .map((unit) => ({
      normalized: normalizeMatchText(unit),
      tokens: contentTokens(unit),
    }))
    .filter((unit) => unit.normalized.length > 0);

  const scoreUnits = (
    units: readonly string[],
  ): Omit<
    CandidateMatchScore,
    "kind" | "id" | "ownerKey" | "experience" | "project"
  > => {
    let exactSubstring = false;
    let bestUnitContainment = 0;
    let bestUnitShared = 0;
    let anyUnitStrong = false;
    let anyUnitMetricsAgree = false;

    for (const unit of units) {
      const normalizedUnit = normalizeMatchText(unit);
      if (!normalizedUnit) continue;
      const unitTokens = contentTokens(unit);
      const unitMetrics = extractMetricTokens(unit);
      const unitConflicts = extractConflictWords(normalizedUnit);
      const minExactLen = HAS_CJK_PATTERN.test(normalizedUnit) ? 8 : 20;

      // Every quantitative metric (including sign) across title, claim,
      // heroMetric, and supportingContext must exist in THIS specific
      // achievement/project unit so no unverified figure or opposite sign can
      // ever attribute a proof point to an employer.
      const unitMetricsAgree = allProofMetrics.every((metric) =>
        unitMetrics.has(metric),
      );
      if (!unitMetricsAgree) continue;

      anyUnitMetricsAgree = true;
      const auxiliaryAddsConflict = [...proofAuxiliaryConflicts].some(
        (word) => !unitConflicts.has(word),
      );
      let unitExactMatch = false;
      let unitContainment = 0;
      let unitShared = 0;

      for (const proofUnit of proofUnits) {
        if (!auxiliaryAddsConflict) {
          const minProofLen = HAS_CJK_PATTERN.test(proofUnit.normalized)
            ? 8
            : 20;
          if (proofUnit.normalized === normalizedUnit) {
            unitExactMatch = true;
          } else {
            const proofInUnit =
              proofUnit.normalized.length >= minProofLen
                ? findWordBoundedSubstringMatch(
                    normalizedUnit,
                    proofUnit.normalized,
                  )
                : null;
            if (
              proofInUnit &&
              !hasResidueConflict(normalizedUnit, proofInUnit)
            ) {
              unitExactMatch = true;
            } else {
              const unitInProof =
                normalizedUnit.length >= minExactLen
                  ? findWordBoundedSubstringMatch(
                      proofUnit.normalized,
                      normalizedUnit,
                    )
                  : null;
              if (
                unitInProof &&
                !hasResidueConflict(proofUnit.normalized, unitInProof)
              ) {
                unitExactMatch = true;
              }
            }
          }
        }
        // Token overlap is computed solely to detect cross-employer ambiguity
        // (fail-closed); it never grants inferred attribution on its own.
        if (proofUnit.tokens.size >= 3) {
          let shared = 0;
          for (const token of proofUnit.tokens) {
            if (unitTokens.has(token)) shared += 1;
          }
          const containment = shared / proofUnit.tokens.size;
          if (
            containment > unitContainment ||
            (containment === unitContainment && shared > unitShared)
          ) {
            unitContainment = containment;
            unitShared = shared;
          }
        }
      }

      if (unitExactMatch) exactSubstring = true;
      if (
        unitContainment > bestUnitContainment ||
        (unitContainment === bestUnitContainment && unitShared > bestUnitShared)
      ) {
        bestUnitContainment = unitContainment;
        bestUnitShared = unitShared;
      }
      if (unitExactMatch) {
        anyUnitStrong = true;
      }
    }

    const score =
      (exactSubstring && anyUnitMetricsAgree ? 2.0 : 0) +
      (anyUnitMetricsAgree ? bestUnitContainment : 0) +
      (allProofMetrics.length > 0 && anyUnitMetricsAgree ? 0.25 : 0);

    return {
      exactSubstring,
      bestUnitContainment,
      bestUnitShared,
      allRequiredMetricsMatch: anyUnitMetricsAgree,
      strong: anyUnitStrong,
      score,
    };
  };

  const candidates: CandidateMatchScore[] = [];

  for (const experience of experiences) {
    if (experience.isDraft) continue;
    const units = [experience.summary, ...experience.achievements].filter(
      (part): part is string => Boolean(part?.trim()),
    );
    if (units.length === 0) continue;
    candidates.push({
      kind: "experience",
      id: experience.id,
      ownerKey: exactEmployerOwnerKey(experience.companyName, experience.id),
      experience,
      ...scoreUnits(units),
    });
  }

  for (const project of projects) {
    const parts = [project.summary, project.outcome].filter(
      (part): part is string => Boolean(part?.trim()),
    );
    if (parts.length === 0) continue;
    const units =
      parts.length > 1
        ? [...parts, [project.name, ...parts].join(" ")]
        : [parts[0]!, `${project.name} ${parts[0]!}`];
    candidates.push({
      kind: "project",
      id: project.id,
      ownerKey: `project:${project.id}`,
      project,
      ...scoreUnits(units),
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
): CandidateExperience[] {
  const nonDraft = experiences.filter((exp) => !exp.isDraft);
  const exactNeedle = normalizeProofEntityName(employerName);
  if (!exactNeedle) return [];
  return nonDraft.filter(
    (exp) => normalizeProofEntityName(exp.companyName) === exactNeedle,
  );
}

function narrowExplicitEmployerToExperience(
  entry: CandidateProofBankEntry,
  matchingExperiences: readonly CandidateExperience[],
  explicitEmployerName: string,
  explicitRoleTitle: string | null,
  projects: ResolvedProofBankProjectRef[],
): ResolvedProofBankProvenance {
  if (explicitRoleTitle) {
    const normalizedRole = normalizeProofEntityName(explicitRoleTitle);
    const roleMatches = matchingExperiences.filter(
      (exp) => normalizeProofEntityName(exp.title) === normalizedRole,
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
    const scored = scoreCandidatesAgainstProof(entry, roleMatches, []);
    const top1 = scored[0];
    const top2 = scored[1];
    if (
      top1 &&
      top1.experience &&
      top1.strong &&
      (!top2 || top1.score - top2.score >= 0.2)
    ) {
      // Narrowing between multiple roles via achievement similarity is inferred,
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
  // specific role via achievement similarity is inferred (source: "inferred"),
  // never promoted to a saved experience link.
  const scored = scoreCandidatesAgainstProof(entry, matchingExperiences, []);
  const top1 = scored[0];
  const top2 = scored[1];
  if (
    top1 &&
    top1.experience &&
    top1.strong &&
    (!top2 || top1.score - top2.score >= 0.2)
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
  const projectById = new Map(
    profile.projects.map((project) => [project.id, project]),
  );
  const rawProjectIds = entry.projectIds.map((id) => id.trim()).filter(Boolean);
  const explicitProjects: ResolvedProofBankProjectRef[] = rawProjectIds
    .map((id) => projectById.get(id))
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
    );
    if (matchingExperiences.length > 0) {
      return narrowExplicitEmployerToExperience(
        entry,
        matchingExperiences,
        explicitEmployerName,
        explicitRoleTitle,
        explicitProjects,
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

  // Legacy unlinked entry: strictly ground against saved experiences and
  // projects requiring metric agreement and an unambiguous margin across owners.
  const scored = scoreCandidatesAgainstProof(
    entry,
    profile.experiences,
    profile.projects,
  );
  const top1 = scored[0];
  if (!top1 || !top1.strong) {
    return formatUnattributedProvenance();
  }

  const bestOtherOwner = scored.find(
    (candidate) => candidate.ownerKey !== top1.ownerKey,
  );
  const blockedByOtherOwner =
    bestOtherOwner !== undefined &&
    (bestOtherOwner.strong ||
      top1.score - bestOtherOwner.score < 0.3 ||
      (bestOtherOwner.bestUnitContainment >= 0.55 &&
        bestOtherOwner.bestUnitShared >= 3));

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
    const sameOwnerCompetitor = scored.find(
      (candidate) =>
        candidate.id !== top1.id && candidate.ownerKey === top1.ownerKey,
    );
    if (sameOwnerCompetitor && top1.score - sameOwnerCompetitor.score < 0.2) {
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
  return profile.proofBank.map((entry) => ({
    entry,
    provenance: resolveProofEntryProvenance(entry, profile),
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
