import type { LiveImageInput } from "@nestor/contracts";

// A manual screenshot and a sample can share the same outstanding OS or tab request.
export class MeetingShot {
  private pending: Promise<LiveImageInput> | undefined;
  private whole: Promise<LiveImageInput> | undefined;
  private generation = 0;
  constructor(
    private readonly read: (wholeTab: boolean) => Promise<Uint8Array>,
  ) {}
  reset() {
    this.generation++;
    this.pending = undefined;
    this.whole = undefined;
  }
  /** Never shared with a sample, so the view history stays cropped. */
  async captureWhole() {
    while (this.pending || this.whole)
      await (this.pending ?? this.whole)?.catch(() => undefined);
    const task = this.captureOnce(true).finally(() => {
      if (this.whole === task) this.whole = undefined;
    });
    this.whole = task;
    return task;
  }
  capture() {
    if (this.pending) return this.pending;
    const before = this.whole?.catch(() => undefined) ?? Promise.resolve();
    const task = before
      .then(() => this.captureOnce(false))
      .finally(() => {
        if (this.pending === task) this.pending = undefined;
      });
    this.pending = task;
    return task;
  }
  private async captureOnce(wholeTab: boolean): Promise<LiveImageInput> {
    const generation = this.generation;
    const bytes = await this.read(wholeTab);
    if (generation !== this.generation)
      throw new Error("Meeting source changed. No screenshot sent.");
    return { bytes, mimeType: "image/jpeg", name: "meeting.jpg" };
  }
}
