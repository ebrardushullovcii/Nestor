import type { ApplyRun } from "./apply-run";

export function storeContextPart(
  run: ApplyRun,
  text: string,
  pageChars = 16_000,
): string {
  return run.contextParts.store(text, pageChars);
}

export function note(run: ApplyRun, text: string) {
  run.notes.push(text);
  run.timeline.push({
    at: run.now().toISOString(),
    text,
    label: "Application activity",
  });
}
