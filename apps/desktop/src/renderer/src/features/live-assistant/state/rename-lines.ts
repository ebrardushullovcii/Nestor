import type { LiveAssistantState } from "@nestor/contracts";

export function renameLines(
  lines: LiveAssistantState["lines"],
  id: string,
  name: string,
) {
  return lines.map((line) => {
    if (line.id !== id) return line;
    const next = { ...line };
    if (name) next.speakerName = name;
    else delete next.speakerName;
    return next;
  });
}
