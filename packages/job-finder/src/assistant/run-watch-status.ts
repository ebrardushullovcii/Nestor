export interface RunStatus {
  jobIds?: string[];
  done: boolean;
  summary: string;
  details: unknown;
  pendingHandoffKey?: string;
  resultKey?: string;
  /** Compact single-line live status shown while running without posting chat spam. */
  liveActivity?: string;
  /** Deduplicated milestone notice posted directly to chat while a large batch runs. */
  milestone?: { key: string; text: string };
}

export function plural(
  count: number,
  singular: string,
  pluralWord = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

export function formatBreakdown(
  parts: readonly (readonly [number, string])[],
): string {
  return parts
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(", ");
}
