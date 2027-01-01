/** A save that lost to a newer one. The editor reloads and keeps going. */
export class ResumeChangedError extends Error {
  override readonly name = "ResumeChangedError";
}
