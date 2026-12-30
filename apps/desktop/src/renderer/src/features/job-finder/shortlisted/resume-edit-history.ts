import type { ResumeDraft } from "@nestor/contracts";

export function emptyHistory() {
  return {
    past: [] as ResumeDraft[],
    future: [] as ResumeDraft[],
    typing: null as { field: string; at: number } | null,
  };
}
