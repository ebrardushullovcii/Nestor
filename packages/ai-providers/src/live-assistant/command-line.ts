/** Splits a command line on whitespace, keeping quoted parts whole. */
export function splitCommandLine(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (const char of command) {
    if ((char === '"' || char === "'") && (quote === null || quote === char)) {
      quote = quote === null ? char : null;
    } else if (quote === null && /\s/u.test(char)) {
      if (current.length > 0) tokens.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (quote !== null) throw new Error("The command has an unterminated quote.");
  if (current.length > 0) tokens.push(current);
  return tokens;
}

/** Fills `{audio}`, `{output}`, `{language}` and `{source}` in one argument. */
export function fillPlaceholders(
  arg: string,
  values: Readonly<Record<"audio" | "output" | "language" | "source", string>>,
): string {
  return arg.replace(
    /\{(audio|output|language|source)\}/gu,
    (_, key: string) => values[key as keyof typeof values],
  );
}

const AUDIO_EXTENSIONS: ReadonlyArray<readonly [string, string]> = [
  ["webm", ".webm"],
  ["ogg", ".ogg"],
  ["mpeg", ".mp3"],
  ["mp3", ".mp3"],
  ["wav", ".wav"],
  ["mp4", ".m4a"],
];

export function audioFileExtension(mimeType: string): string {
  return (
    AUDIO_EXTENSIONS.find(([part]) => mimeType.includes(part))?.[1] ?? ".audio"
  );
}

/** Engine output is plain text, or JSON with a `text` field. */
export function readTranscriptOutput(output: string): string | null {
  const trimmed = output.trim();
  if (trimmed.length === 0) return null;
  if (!trimmed.startsWith("{")) return trimmed;
  const parsed = JSON.parse(trimmed) as { text?: unknown };
  return typeof parsed.text === "string" && parsed.text.trim().length > 0
    ? parsed.text.trim()
    : null;
}
