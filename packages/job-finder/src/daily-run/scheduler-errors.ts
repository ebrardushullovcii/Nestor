import type { AiAccessBlock } from "@nestor/ai-providers/access-state";

export function formatAiAccountPauseReason(block: AiAccessBlock): string {
  // A retired model or missing route is fixed in Settings > AI; its message
  // says so, and it never points at Needs you.
  if (block.owner === "nestor" || block.reason === "route")
    return block.message;
  const providerWords = block.providerMessage?.replace(/\s+/gu, " ").trim();
  if (!providerWords) return block.message;
  const trimmed =
    providerWords.length > 240
      ? `${providerWords.slice(0, 239)}…`
      : providerWords;
  if (/\b(?:Needs you|Settings\s*>\s*AI)\b/iu.test(trimmed)) {
    return trimmed;
  }
  const suffix = trimmed.endsWith(".") ? "" : ".";
  return `${trimmed}${suffix} Open Needs you or Settings > AI.`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return "Daily run stopped unexpectedly.";
}
