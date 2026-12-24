import { plainFailure } from "../plain-failure";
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

/** Shown until the next answer, or until the meeting can be seen again. */
export function reportCapture(
  services: LiveServices,
  { message, fix }: LiveSightProblem,
  question: string,
) {
  services.emit({
    type: "problem",
    message,
    question,
    ...(fix ? { fix } : {}),
  });
}

export function sightProblem(error: unknown): LiveSightProblem {
  const message = plainFailure(error);
  return error instanceof CaptureProblem && error.fix
    ? { message, fix: error.fix }
    : { message };
}
