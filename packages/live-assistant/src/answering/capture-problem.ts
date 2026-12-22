import type { LiveScreenshotFix, LiveSightProblem } from "@nestor/contracts";
import type { LiveServices } from "../live-services";

/** A failed screenshot, in words for the person, with a one-click way out. */
export class CaptureProblem extends Error {
  constructor(
    message: string,
    readonly fix?: LiveScreenshotFix,
  ) {
    super(message);
  }
}

export function reportCapture(
  services: LiveServices,
  { message, fix }: LiveSightProblem,
  { question, sent }: { question: string; sent?: boolean },
) {
  services.emit({
    type: "screenshot-error",
    message: sent ? "Answered without a picture. " + message : message,
    ...(fix ? { fix, question } : {}),
  });
}

export function sightProblem(error: unknown): LiveSightProblem {
  const message =
    error instanceof Error ? error.message : "Couldn’t take a picture.";
  return error instanceof CaptureProblem && error.fix
    ? { message, fix: error.fix }
    : { message };
}
