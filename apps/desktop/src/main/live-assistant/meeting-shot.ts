import type { LiveImageInput } from "@nestor/contracts";

// A manual screenshot and a sample can share the same outstanding OS or tab request.
export class MeetingShot {
  private pending: Promise<LiveImageInput> | undefined;
  private generation = 0;
  constructor(private readonly read: () => Promise<Uint8Array>) {}
  reset() {
    this.generation++;
    this.pending = undefined;
  }
  capture() {
    if (this.pending) return this.pending;
    const task = this.captureOnce().finally(() => {
      if (this.pending === task) this.pending = undefined;
    });
    this.pending = task;
    return task;
  }
  private async captureOnce(): Promise<LiveImageInput> {
    const generation = this.generation;
    const bytes = await this.read();
    if (generation !== this.generation)
      throw new Error("Meeting source changed. No screenshot sent.");
    return { bytes, mimeType: "image/jpeg", name: "meeting.jpg" };
  }
}
