import { wantedAgain } from "./call-link";
import { soundHint } from "./meeting-browser";
import type { MeetingParts } from "./meeting-recovery";

/** People often join after pressing Start, so keep looking during the call. */
const SCAN_MS = 8000;

/** Looks for a meeting to offer, and keeps the browser ready for a click. */
export class MeetingSearch {
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private readonly parts: MeetingParts,
    private readonly active: () => boolean,
    /** The person wants to be asked about meetings that are found. */
    private readonly offers: () => boolean,
  ) {}
  scan() {
    clearTimeout(this.timer);
    if (!this.active()) return;
    void this.look().finally(() => {
      clearTimeout(this.timer);
      if (this.active()) this.timer = setTimeout(() => this.scan(), SCAN_MS);
    });
  }
  private async look() {
    const { browser, chooser, source, standby } = this.parts;
    // Open for the whole call, so a click in the browser always works.
    await standby.refresh(browser.audio);
    this.hint();
    if (chooser.busy()) return;
    if (source.insteadOf)
      return void (await standby.connect(
        browser.audio,
        wantedAgain(source.insteadOf),
      ));
    if (this.offers() && (!source.title || source.missing))
      await chooser.scan(standby.counts);
  }
  hint() {
    const { browser, chooser, standby } = this.parts;
    const ready = standby.ready();
    chooser.hint(this.active() ? soundHint(browser, ready) : undefined);
  }
}
