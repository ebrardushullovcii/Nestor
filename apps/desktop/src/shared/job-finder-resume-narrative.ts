const INLINE_BULLET_GLYPH_CLASS = "●•▪◦‣";
const INLINE_BULLET_GLYPH_PATTERN = new RegExp(
  `[${INLINE_BULLET_GLYPH_CLASS}]`,
  "g",
);
const LEADING_BULLET_GLYPH_PATTERN = new RegExp(
  `^[\\s${INLINE_BULLET_GLYPH_CLASS}\\-–—*]+`,
);
const INLINE_BULLET_SPLIT_PATTERN = new RegExp(
  `\\s*[${INLINE_BULLET_GLYPH_CLASS}]\\s*`,
);
const SENTENCE_BOUNDARY_PATTERN = /(?<=[.!?])\s+(?=["'([A-Z0-9])/;
const LEAD_SENTENCE_BUDGET = 160;

/**
 * Imported resumes routinely split the .NET family across a space
 * ("ASP .NET Core") or drop the space after a list comma ("C#,.NET"), so
 * the same stack reads as a different token in the bullets than in the
 * skills line. Both a recruiter and a keyword-matching ATS see the
 * mismatch, so normalize the spacing deterministically at render time for
 * the preview and the export alike.
 */
export function normalizeResumeTokenSpacing(value: string): string {
  return (
    value
      // "ASP .NET" / "VB .Net" / "ADO .NET" are one token.
      .replace(
        /\b(ASP|VB|ADO)\s+\.(NET)\b/gi,
        (_match, prefix: string, suffix: string) => `${prefix}.${suffix}`,
      )
      // A list comma always takes one following space. Digits are skipped so
      // thousands separators ("1,000") stay intact.
      .replace(/,(?![\s\d])/g, ", ")
      .replace(/[ \t]{2,}/g, " ")
  );
}

/**
 * Bullet glyphs are layout, not content: the list style paints its own
 * marker, so a glyph left inside the text would print twice.
 */
export function stripBulletGlyphs(value: string): string {
  return normalizeResumeTokenSpacing(value)
    .replace(LEADING_BULLET_GLYPH_PATTERN, "")
    .replace(INLINE_BULLET_GLYPH_PATTERN, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function ensureTerminalPunctuation(value: string): string {
  return value.length === 0 || /[\p{Sentence_Terminal}…]$/u.test(value)
    ? value
    : `${value}.`;
}

const LABELED_PROJECT_TECH_STACK_PATTERN =
  /^(Skills used|Skills|Tech stack|Stack|Technologies|Tools|Technologien|Kenntnisse|Tecnolog[ií]as|Comp[eé]tences)\s*:\s*(.+)$/iu;
const PROSE_LIST_ITEM_PREFIX_PATTERN =
  /^(?:and|or|which|that|with|for|to|in|from|while|where|when)\s+/iu;

function stripTrailingPeriod(value: string): string {
  return value.trim().replace(/\.+$/u, "").trim();
}

function parseProjectTechStackLine(
  line: string,
  allowUnlabeled: boolean,
): { label: string | null; text: string } | null {
  const cleaned = stripBulletGlyphs(line);
  if (!cleaned) return null;
  const labeled = LABELED_PROJECT_TECH_STACK_PATTERN.exec(cleaned);
  if (labeled?.[1] && labeled[2]) {
    const text = stripTrailingPeriod(labeled[2]);
    return text ? { label: labeled[1].trim(), text } : null;
  }
  if (!allowUnlabeled) return null;
  const withoutTrailingPeriod = stripTrailingPeriod(cleaned);
  if (!withoutTrailingPeriod.includes(",")) return null;
  if (
    /[!?]/u.test(withoutTrailingPeriod) ||
    /\.\s+/u.test(withoutTrailingPeriod)
  ) {
    return null;
  }
  const items = withoutTrailingPeriod
    .split(/\s*,\s*/u)
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length < 2) return null;
  const isCleanSkillList = items.every(
    (item) =>
      item.length <= 45 &&
      item.split(/\s+/u).length <= 4 &&
      !PROSE_LIST_ITEM_PREFIX_PATTERN.test(item),
  );
  if (!isCleanSkillList) return null;
  return { label: null, text: items.join(", ") };
}

/**
 * Legacy profiles carry inline "● item ● item" lists or long paragraphs in
 * an entry summary while the entry has no real bullets. Present that text as
 * bullets with at most one short lead sentence. Derived bullets keep the
 * summary as their preview target so clicking one still opens the summary
 * field in the editor.
 */
export function presentEntryNarrative(
  entry: {
    summary: string | null;
    bullets: ReadonlyArray<{ id: string; text: string }>;
  },
  options?: { isProject?: boolean },
): {
  summary: string | null;
  bullets: Array<{ id: string; text: string; derivedFromSummary?: boolean }>;
  techStack: { label: string | null; text: string } | null;
} {
  const cleanedBullets = entry.bullets
    .map((bullet) => ({
      ...bullet,
      // Imported bullets arrive as fragments without terminal punctuation,
      // so a rendered list mixed complete sentences with dangling ones.
      text: ensureTerminalPunctuation(stripBulletGlyphs(bullet.text)),
    }))
    .filter((bullet) => bullet.text.length > 0);
  const rawSummary = entry.summary?.trim() ?? "";
  if (!rawSummary) {
    return { summary: null, bullets: cleanedBullets, techStack: null };
  }
  // A line break in a summary ends a line: a project's status and its
  // "Skills used" line never run together.
  const rawLines = rawSummary
    .split(/\s*\n\s*/u)
    .map((line) => line.trim())
    .filter(Boolean);
  let techStack: { label: string | null; text: string } | null = null;
  const lines = [...rawLines];
  if (options?.isProject && lines.length > 0) {
    const parsed = parseProjectTechStackLine(
      lines[lines.length - 1]!,
      lines.length >= 2,
    );
    if (parsed) {
      techStack = parsed;
      lines.pop();
    }
  }
  const summary = lines.join("\n");
  if (!summary) {
    return { summary: null, bullets: cleanedBullets, techStack };
  }
  const paragraph = lines.map(stripBulletGlyphs).filter(Boolean).join("\n");

  const glyphCount = summary.match(INLINE_BULLET_GLYPH_PATTERN)?.length ?? 0;
  let lead: string | null = null;
  let derived: string[] = [];

  if (glyphCount >= 2) {
    const startsWithGlyph = new RegExp(
      `^[\\s${INLINE_BULLET_GLYPH_CLASS}]`,
    ).test(summary);
    const segments = lines
      .flatMap((line) => line.split(INLINE_BULLET_SPLIT_PATTERN))
      .map(stripBulletGlyphs)
      .filter(Boolean);
    const [first, ...rest] = segments;
    if (
      !startsWithGlyph &&
      first !== undefined &&
      first.length <= LEAD_SENTENCE_BUDGET
    ) {
      lead = ensureTerminalPunctuation(first);
      derived = rest;
    } else {
      derived = segments;
    }
  } else if (cleanedBullets.length < 2) {
    const sentences = lines
      .flatMap((line) => line.split(SENTENCE_BOUNDARY_PATTERN))
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    if (sentences.length >= 3) {
      const [first, ...rest] = sentences;
      if (first !== undefined && first.length <= LEAD_SENTENCE_BUDGET) {
        lead = first;
        derived = rest;
      } else {
        derived = sentences;
      }
    } else {
      return { summary: paragraph, bullets: cleanedBullets, techStack };
    }
  } else {
    return { summary: paragraph, bullets: cleanedBullets, techStack };
  }

  const seen = new Set(
    cleanedBullets.map((bullet) => bullet.text.toLowerCase()),
  );
  const derivedBullets = derived
    .map((text) => ensureTerminalPunctuation(stripBulletGlyphs(text)))
    .filter((text) => {
      const key = text.toLowerCase();
      if (!key || seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .map((text, index) => ({
      id: `summary-line-${index + 1}`,
      text,
      derivedFromSummary: true,
    }));

  return {
    summary: lead,
    bullets: [...derivedBullets, ...cleanedBullets],
    techStack,
  };
}
