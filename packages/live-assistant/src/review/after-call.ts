import type { LiveSessionRecord } from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { ResolveJob } from "../session/session-controller";
import { sendsOwnSpeech } from "../settings/speech-consent";
import { createAnswerReviews } from "./answer-reviews";
import { isInterview } from "./call-text";
import { createMeetingSummaries } from "./meeting-summaries";

/** About twenty seconds of talk. Less was a test, or a call that didn't happen. */
const TOO_LITTLE = 300;

/** What the AI writes about a finished call. Each goes its own way, so one that fails leaves the other. */
export function afterCall(
  services: LiveServices,
  routes: LiveRoutes,
  resolveJob: ResolveJob | undefined,
) {
  const summaries = createMeetingSummaries(services, routes);
  const reviews = createAnswerReviews(services, routes, resolveJob);
  return {
    summarize: summaries.start,
    review: reviews.start,
    /** The record with both as they stand now. */
    shown: (record: LiveSessionRecord) =>
      reviews.shown(summaries.shown(record)),
    /** A call was ended: what starts by itself. */
    ended(id: string) {
      const { afterCall: which, ownSpeech } = services.settings();
      // Nobody asked for it, so without an AI there is nothing to complain about.
      if (which === "off" || !routes.model("summary")) return;
      const record = services.store.readRecord(id);
      if (!record) return;
      const interview = isInterview(record.session);
      // After interviews it is on from the start, so not against "Send what I say".
      const asked = interview && sendsOwnSpeech(ownSpeech, interview);
      if (!asked && which !== "every") return;
      const said = record.lines.map(({ text }) => text).join("");
      if (said.length < TOO_LITTLE) return;
      summaries.start(id);
      if (interview && record.lines.some(({ speaker }) => speaker === "me"))
        reviews.start(id);
    },
    /** Someone else said a line than both were told. */
    speakerChanged(id: string) {
      summaries.cancel(id);
      reviews.outdated(id);
    },
    cancel(id: string) {
      summaries.cancel(id);
      reviews.cancel(id);
    },
    shutdown() {
      summaries.shutdown();
      reviews.shutdown();
    },
  };
}
